/**
 * retryWorker.js — Background worker that processes the retry queue
 *
 * Runs every 60 seconds, picks up any leads that failed to reach Close CRM,
 * and retries them with the appropriate Close API client.
 */

const { createCloseClient, createLead, updateLead } = require('./closeClient');
const { getDueItems, markSucceeded, markFailed } = require('./retryQueue');
const logger = require('./logger');

let worker = null;

function buildClientForOrg(orgIndex) {
  const keys = [
    process.env.CLOSE_ORG_1_API_KEY,
    process.env.CLOSE_ORG_2_API_KEY,
    process.env.CLOSE_ORG_3_API_KEY,
  ];
  return createCloseClient(keys[orgIndex]);
}

async function processRetryQueue() {
  const items = getDueItems();

  if (items.length === 0) return;

  logger.info(`Retry worker: processing ${items.length} queued items`);

  for (const item of items) {
    const client = buildClientForOrg(item.org_index);
    const payload = JSON.parse(item.payload);

    try {
      if (item.action === 'create') {
        await createLead(client, payload);
      } else if (item.action === 'update' && item.close_lead_id) {
        await updateLead(client, item.close_lead_id, payload);
      }
      markSucceeded(item.id);
      logger.info(`Retry succeeded for queue item ${item.id}`);
    } catch (err) {
      markFailed(item.id, item.attempts, err.message);
    }
  }
}

function startRetryWorker() {
  if (worker) return;
  // Run immediately, then every 60 seconds
  processRetryQueue();
  worker = setInterval(processRetryQueue, 60 * 1000);
  logger.info('Retry worker started (60s interval)');
}

function stopRetryWorker() {
  if (worker) {
    clearInterval(worker);
    worker = null;
  }
}

module.exports = { startRetryWorker, stopRetryWorker };
