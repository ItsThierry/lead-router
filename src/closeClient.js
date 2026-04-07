/**
 * closeClient.js — Close CRM API client
 *
 * Handles all communication with the Close CRM REST API.
 * Each org has its own API key; clients are created per-org.
 *
 * Close API docs: https://developer.close.com/
 */

const axios = require('axios');
const logger = require('./logger');

const CLOSE_BASE_URL = 'https://api.close.com/api/v1';

// Request timeout in ms
const TIMEOUT = 10000;

/**
 * Create an axios instance configured for a specific Close org.
 *
 * @param {string} apiKey — Close API key for this org
 * @returns {AxiosInstance}
 */
function createCloseClient(apiKey) {
  return axios.create({
    baseURL: CLOSE_BASE_URL,
    timeout: TIMEOUT,
    auth: {
      username: apiKey,
      password: '', // Close uses API key as username, empty password
    },
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    },
  });
}

/**
 * Search for existing leads in a Close org by email and/or phone.
 * Runs email and phone searches in parallel for speed.
 *
 * @param {AxiosInstance} client
 * @param {string|null} email
 * @param {string|null} normalizedPhone
 * @returns {Promise<Object|null>} First matching lead or null
 */
async function findExistingLead(client, email, normalizedPhone) {
  const searches = [];

  if (email) {
    searches.push(
      client.get('/lead/', {
        params: {
          query: `email_address:"${email}"`,
          _fields: 'id,display_name,contacts,date_updated',
        },
      }).then(r => r.data.data || []).catch(err => {
        logger.warn(`Email search failed: ${err.message}`);
        return [];
      })
    );
  }

  if (normalizedPhone) {
    searches.push(
      client.get('/lead/', {
        params: {
          query: `phone_number:"${normalizedPhone}"`,
          _fields: 'id,display_name,contacts,date_updated',
        },
      }).then(r => r.data.data || []).catch(err => {
        logger.warn(`Phone search failed: ${err.message}`);
        return [];
      })
    );
  }

  if (searches.length === 0) return null;

  const results = await Promise.all(searches);
  const allMatches = results.flat();

  if (allMatches.length === 0) return null;

  // If multiple matches, return the most recently updated
  allMatches.sort((a, b) =>
    new Date(b.date_updated) - new Date(a.date_updated)
  );

  return allMatches[0];
}

/**
 * Create a new lead in Close CRM.
 *
 * @param {AxiosInstance} client
 * @param {Object} leadData — normalized lead payload
 * @returns {Promise<Object>} Created lead object
 */
async function createLead(client, leadData) {
  const payload = buildLeadPayload(leadData);
  const response = await client.post('/lead/', payload);
  return response.data;
}

/**
 * Update an existing lead in Close CRM.
 * Merges new contact info into the existing lead.
 *
 * @param {AxiosInstance} client
 * @param {string} leadId
 * @param {Object} leadData
 * @returns {Promise<Object>} Updated lead object
 */
async function updateLead(client, leadId, leadData) {
  // For updates, we patch the lead and append new contact info
  const payload = buildLeadPayload(leadData);

  // Get existing contacts first to avoid overwriting
  const existing = await client.get(`/lead/${leadId}/`, {
    params: { _fields: 'id,contacts' },
  });

  const existingContacts = existing.data.contacts || [];

  // Merge: add new contact only if email doesn't already exist
  const existingEmails = existingContacts
    .flatMap(c => c.emails || [])
    .map(e => e.email?.toLowerCase());

  const newContacts = (payload.contacts || []).filter(contact => {
    const contactEmails = (contact.emails || []).map(e => e.email?.toLowerCase());
    return !contactEmails.some(e => existingEmails.includes(e));
  });

  const updatePayload = {
    ...payload,
    contacts: [...existingContacts, ...newContacts],
  };

  const response = await client.put(`/lead/${leadId}/`, updatePayload);
  return response.data;
}

/**
 * Build a Close CRM lead payload from normalized lead data.
 *
 * @param {Object} leadData
 * @returns {Object} Close API payload
 */
function buildLeadPayload(leadData) {
  const { name, company, email, phone, source, customFields = {} } = leadData;

  const contact = {};

  if (name) contact.name = name;

  if (email) {
    contact.emails = [{ email, type: 'office' }];
  }

  if (phone) {
    contact.phones = [{ phone, type: 'office' }];
  }

  const payload = {
    name: company || name || 'Unknown Lead',
    contacts: Object.keys(contact).length > 0 ? [contact] : [],
  };

  if (source) {
    payload.source = source;
  }

  // Map any custom fields
  Object.entries(customFields).forEach(([key, value]) => {
    payload[key] = value;
  });

  return payload;
}

module.exports = { createCloseClient, findExistingLead, createLead, updateLead };
