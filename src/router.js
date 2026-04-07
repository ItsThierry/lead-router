/**
 * router.js — Core lead routing logic
 *
 * This is the brain of the system. Given an inbound lead:
 *
 *   1. Normalize email and phone
 *   2. Search all 3 orgs in parallel for duplicates
 *   3a. If duplicate found → update that lead in that org (skip round robin)
 *   3b. If no duplicate → get next org via round robin → create lead
 *   4. Log the decision to SQLite
 *   5. On Close API failure → enqueue for retry
 */

const { createCloseClient, findExistingLead, createLead, updateLead } = require('./closeClient');
const { getNextOrg } = require('./roundRobin');
const { normalizePhone } = require('./phoneNormalizer');
const { enqueue } = require('./retryQueue');
const db = require('./db');
const logger = require('./logger');

// Build Close clients for all 3 orgs at startup
function buildOrgClients() {
  const keys = [
    process.env.CLOSE_ORG_1_API_KEY,
    process.env.CLOSE_ORG_2_API_KEY,
    process.env.CLOSE_ORG_3_API_KEY,
  ];

  if (keys.some(k => !k)) {
    throw new Error(
      'Missing Close API keys. Set CLOSE_ORG_1_API_KEY, CLOSE_ORG_2_API_KEY, CLOSE_ORG_3_API_KEY in .env'
    );
  }

  return keys.map(key => createCloseClient(key));
}

let orgClients;

function getOrgClients() {
  if (!orgClients) orgClients = buildOrgClients();
  return orgClients;
}

/**
 * Process an inbound lead.
 *
 * @param {Object} leadData
 * @param {string} [leadData.name]
 * @param {string} [leadData.email]
 * @param {string} [leadData.phone]
 * @param {string} [leadData.company]
 * @param {string} [leadData.source]
 * @param {Object} [leadData.customFields]
 *
 * @returns {Promise<Object>} Result object with action, org, and Close lead ID
 */
async function processLead(leadData) {
  const clients = getOrgClients();

  // Normalize inputs
  const email = leadData.email?.trim().toLowerCase() || null;
  const normalizedPhone = normalizePhone(leadData.phone);

  const normalizedLead = {
    ...leadData,
    email,
    phone: normalizedPhone,
  };

  logger.info('Processing inbound lead', {
    email,
    phone: normalizedPhone,
    name: leadData.name,
    company: leadData.company,
  });

  // ── Step 1: Parallel duplicate search across all 3 orgs ──────────────────

  const dupSearches = clients.map((client, idx) =>
    findExistingLead(client, email, normalizedPhone)
      .then(lead => lead ? { orgIndex: idx, lead } : null)
      .catch(err => {
        logger.warn(`Dedup search failed for org ${idx + 1}`, { error: err.message });
        return null;
      })
  );

  const dupResults = await Promise.all(dupSearches);
  const duplicates = dupResults.filter(Boolean);

  // ── Step 2: Route based on dedup result ──────────────────────────────────

  let action, orgIndex, closeLead, counterValue = null, dupOrgIndex = null;

  if (duplicates.length > 0) {
    // Duplicate found — route to existing org

    if (duplicates.length > 1) {
      // Edge case: lead exists in multiple orgs (data from before this system)
      // Route to most recently updated
      duplicates.sort((a, b) =>
        new Date(b.lead.date_updated) - new Date(a.lead.date_updated)
      );
      logger.warn('Duplicate found in multiple orgs — routing to most recent', {
        orgs: duplicates.map(d => d.orgIndex + 1),
        selectedOrg: duplicates[0].orgIndex + 1,
      });
    }

    const dup = duplicates[0];
    orgIndex = dup.orgIndex;
    dupOrgIndex = orgIndex;
    action = duplicates.length > 1 ? 'dedup_conflict_resolved' : 'updated';

    logger.info(`Duplicate found in org ${orgIndex + 1} — updating existing lead`, {
      closeLeadId: dup.lead.id,
    });

    try {
      closeLead = await updateLead(clients[orgIndex], dup.lead.id, normalizedLead);
    } catch (err) {
      logger.error(`Failed to update lead in org ${orgIndex + 1}`, { error: err.message });
      enqueue({
        orgIndex,
        action: 'update',
        closeLeadId: dup.lead.id,
        payload: normalizedLead,
        error: err.message,
      });
      logDecision({
        email, phone: normalizedPhone, name: leadData.name,
        action: 'error', orgIndex, counterValue: null,
        dupOrgIndex, error: err.message, payload: normalizedLead,
      });
      throw err;
    }

  } else {
    // No duplicate — round robin create

    const rr = getNextOrg();
    orgIndex = rr.orgIndex;
    counterValue = rr.counterValue;
    action = 'created';

    logger.info(`No duplicate found — creating in org ${orgIndex + 1} (counter: ${counterValue})`, {
      orgIndex,
    });

    try {
      closeLead = await createLead(clients[orgIndex], normalizedLead);
    } catch (err) {
      logger.error(`Failed to create lead in org ${orgIndex + 1}`, { error: err.message });
      enqueue({
        orgIndex,
        action: 'create',
        payload: normalizedLead,
        error: err.message,
      });
      logDecision({
        email, phone: normalizedPhone, name: leadData.name,
        action: 'error', orgIndex, counterValue,
        dupOrgIndex: null, error: err.message, payload: normalizedLead,
      });
      throw err;
    }
  }

  // ── Step 3: Log the decision ─────────────────────────────────────────────

  logDecision({
    email,
    phone: normalizedPhone,
    name: leadData.name,
    action,
    orgIndex,
    counterValue,
    closeLeadId: closeLead.id,
    dupOrgIndex,
    payload: normalizedLead,
  });

  logger.info('Lead processed successfully', {
    action,
    org: orgIndex + 1,
    closeLeadId: closeLead.id,
  });

  return {
    success: true,
    action,
    org: orgIndex + 1,
    closeLeadId: closeLead.id,
    counterValue,
  };
}

/**
 * Write a routing decision to the SQLite audit log.
 */
function logDecision({ email, phone, name, action, orgIndex, counterValue, closeLeadId, dupOrgIndex, error, payload }) {
  db.prepare(`
    INSERT INTO routing_log
      (lead_email, lead_phone, lead_name, action, routed_to_org, close_lead_id, counter_value, duplicate_found_in_org, error_message, payload)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    email || null,
    phone || null,
    name || null,
    action,
    orgIndex !== undefined ? orgIndex + 1 : null,
    closeLeadId || null,
    counterValue || null,
    dupOrgIndex !== undefined && dupOrgIndex !== null ? dupOrgIndex + 1 : null,
    error || null,
    JSON.stringify(payload),
  );
}

module.exports = { processLead };
