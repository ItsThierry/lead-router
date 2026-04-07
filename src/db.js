/**
 * db.js — SQLite database initialization and schema
 *
 * Uses better-sqlite3 for synchronous, atomic operations.
 * SQLite's WAL mode + exclusive transactions give us the same
 * atomicity guarantees as Redis INCR — no race conditions under load.
 */

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DB_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DB_DIR, 'lead_router.db');

// Ensure data directory exists
if (!fs.existsSync(DB_DIR)) {
  fs.mkdirSync(DB_DIR, { recursive: true });
}

const db = new Database(DB_PATH);

// Enable WAL mode for better concurrent read performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ── Schema ────────────────────────────────────────────────────────────────────

db.exec(`
  -- Round robin counter (single row, updated atomically)
  CREATE TABLE IF NOT EXISTS round_robin (
    id      INTEGER PRIMARY KEY CHECK (id = 1),
    counter INTEGER NOT NULL DEFAULT 0
  );

  -- Seed counter if not exists
  INSERT OR IGNORE INTO round_robin (id, counter) VALUES (1, 0);

  -- Full audit log of every routing decision
  CREATE TABLE IF NOT EXISTS routing_log (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp     TEXT NOT NULL DEFAULT (datetime('now')),
    lead_email    TEXT,
    lead_phone    TEXT,
    lead_name     TEXT,
    action        TEXT NOT NULL,  -- 'created' | 'updated' | 'dedup_conflict_resolved' | 'error'
    routed_to_org INTEGER,        -- 1, 2, or 3
    close_lead_id TEXT,
    counter_value INTEGER,
    duplicate_found_in_org INTEGER,
    error_message TEXT,
    payload       TEXT            -- full JSON payload for debugging
  );

  -- Retry queue for failed Close API calls
  CREATE TABLE IF NOT EXISTS retry_queue (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    next_retry  TEXT NOT NULL DEFAULT (datetime('now')),
    attempts    INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    org_index   INTEGER NOT NULL,
    action      TEXT NOT NULL,   -- 'create' | 'update'
    close_lead_id TEXT,          -- for updates
    payload     TEXT NOT NULL,   -- JSON payload to send
    last_error  TEXT
  );
`);

module.exports = db;
