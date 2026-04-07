/**
 * retryQueue.js — Retry queue for failed Close API calls
 *
 * If Close API is temporarily down or rate-limits us, we don't lose the lead.
 * Failed requests are written to SQLite and retried with exponential backoff.
 *
 * Retry schedule: 1min → 5min → 15min (3 attempts max by default)
 */

const db = require('./db');
const logger = require('./logger');

const RETRY_DELAYS_MS = [
  1 * 60 * 1000,   // 1 minute
  5 * 60 * 1000,   // 5 minutes
  15 * 60 * 1000,  // 15 minutes
];

/**
 * Add a failed request to the retry queue.
 *
 * @param {Object} params
 * @param {number} params.orgIndex — 0-based org index
 * @param {string} params.action — 'create' | 'update'
 * @param {string|null} params.closeLeadId — for updates
 * @param {Object} params.payload — lead data
 * @param {string} params.error — error message
 */
function enqueue({ orgIndex, action, closeLeadId = null, payload, error }) {
  const nextRetry = new Date(Date.now() + RETRY_DELAYS_MS[0]).toISOString();

  db.prepare(`
    INSERT INTO retry_queue (org_index, action, close_lead_id, payload, last_error, next_retry)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(orgIndex, action, closeLeadId, JSON.stringify(payload), error, nextRetry);

  logger.warn('Lead queued for retry', { orgIndex, action, closeLeadId, error });
}

/**
 * Get all items due for retry.
 *
 * @returns {Array}
 */
function getDueItems() {
  return db.prepare(`
    SELECT * FROM retry_queue
    WHERE next_retry <= datetime('now')
      AND attempts < max_attempts
    ORDER BY created_at ASC
    LIMIT 10
  `).all();
}

/**
 * Mark a retry item as succeeded (remove from queue).
 *
 * @param {number} id
 */
function markSucceeded(id) {
  db.prepare('DELETE FROM retry_queue WHERE id = ?').run(id);
}

/**
 * Mark a retry item as failed, scheduling next retry or marking as exhausted.
 *
 * @param {number} id
 * @param {number} attempts
 * @param {string} error
 */
function markFailed(id, attempts, error) {
  const nextAttempt = attempts + 1;

  if (nextAttempt >= 3) {
    // Max attempts reached — mark as permanently failed but keep for audit
    db.prepare(`
      UPDATE retry_queue
      SET attempts = ?, last_error = ?, next_retry = '9999-01-01'
      WHERE id = ?
    `).run(nextAttempt, error, id);
    logger.error('Retry exhausted — lead permanently failed', { id, error });
  } else {
    const delay = RETRY_DELAYS_MS[nextAttempt] || RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
    const nextRetry = new Date(Date.now() + delay).toISOString();
    db.prepare(`
      UPDATE retry_queue
      SET attempts = ?, last_error = ?, next_retry = ?
      WHERE id = ?
    `).run(nextAttempt, error, nextRetry, id);
    logger.warn('Retry rescheduled', { id, nextAttempt, nextRetry });
  }
}

/**
 * Get retry queue stats.
 */
function getQueueStats() {
  const pending = db.prepare(
    `SELECT COUNT(*) as cnt FROM retry_queue WHERE attempts < max_attempts AND next_retry != '9999-01-01'`
  ).get();
  const failed = db.prepare(
    `SELECT COUNT(*) as cnt FROM retry_queue WHERE next_retry = '9999-01-01'`
  ).get();
  return { pending: pending.cnt, permanently_failed: failed.cnt };
}

module.exports = { enqueue, getDueItems, markSucceeded, markFailed, getQueueStats };
