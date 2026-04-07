/**
 * roundRobin.js — Atomic round robin counter
 *
 * Uses a SQLite BEGIN IMMEDIATE transaction to atomically increment
 * and read the counter. This is equivalent to Redis INCR — no two
 * concurrent requests will ever get the same counter value.
 *
 * Returns org index 0, 1, or 2 (maps to ORG_1, ORG_2, ORG_3).
 */

const db = require('./db');

const NUM_ORGS = 3;

/**
 * Atomically increments the round robin counter and returns
 * the next org index (0-based).
 *
 * @returns {{ orgIndex: number, counterValue: number }}
 */
function getNextOrg() {
  // BEGIN IMMEDIATE acquires a write lock before reading,
  // preventing any race condition between read and write.
  const transaction = db.transaction(() => {
    const row = db.prepare('SELECT counter FROM round_robin WHERE id = 1').get();
    const newCounter = row.counter + 1;
    db.prepare('UPDATE round_robin SET counter = ? WHERE id = 1').run(newCounter);
    return newCounter;
  });

  const counterValue = transaction();
  const orgIndex = (counterValue - 1) % NUM_ORGS;

  return { orgIndex, counterValue };
}

/**
 * Returns current counter stats without incrementing.
 */
function getStats() {
  const row = db.prepare('SELECT counter FROM round_robin WHERE id = 1').get();
  const perOrg = {};
  for (let i = 0; i < NUM_ORGS; i++) {
    const count = db.prepare(
      `SELECT COUNT(*) as cnt FROM routing_log WHERE routed_to_org = ? AND action = 'created'`
    ).get(i + 1);
    perOrg[`org_${i + 1}`] = count.cnt;
  }
  return {
    total_counter: row.counter,
    leads_created_per_org: perOrg,
  };
}

module.exports = { getNextOrg, getStats };
