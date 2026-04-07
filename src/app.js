/**
 * app.js — Express application
 *
 * Endpoints:
 *
 *   POST /route-lead       — Inbound lead from your form API
 *   GET  /health           — Health check (uptime, DB status)
 *   GET  /stats            — Routing stats (assignments per org, retry queue)
 *   GET  /log              — Last N routing decisions (for debugging)
 */

require('dotenv').config();

const express = require('express');
const { processLead } = require('./router');
const { getStats } = require('./roundRobin');
const { getQueueStats } = require('./retryQueue');
const { startRetryWorker } = require('./retryWorker');
const db = require('./db');
const logger = require('./logger');

const app = express();

app.use(express.json());

// ── Request logging middleware ────────────────────────────────────────────────

app.use((req, res, next) => {
  logger.info(`${req.method} ${req.path}`, {
    ip: req.ip,
    body: req.method === 'POST' ? req.body : undefined,
  });
  next();
});

// ── API key authentication middleware ─────────────────────────────────────────

app.use((req, res, next) => {
  // Skip auth for health check (monitoring tools don't send keys)
  if (req.path === '/health') return next();

  const apiKey = req.headers['x-api-key'];
  if (!apiKey || apiKey !== process.env.ROUTER_API_KEY) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
});

// ── POST /route-lead ──────────────────────────────────────────────────────────

/**
 * Main endpoint. Your existing GitHub-hosted API calls this after
 * receiving a form submission.
 *
 * Expected body:
 * {
 *   "name": "Jane Smith",           // optional
 *   "email": "jane@example.com",    // recommended for dedup
 *   "phone": "555-123-4567",        // recommended for dedup
 *   "company": "Acme Corp",         // optional
 *   "source": "landing-page-v2",    // optional, tracked in Close
 *   "customFields": {}              // optional, any extra Close fields
 * }
 */
app.post('/route-lead', async (req, res) => {
  const { name, email, phone, company, source, customFields } = req.body;

  // Validate — need at least one identifier for dedup
  if (!email && !phone) {
    return res.status(400).json({
      error: 'At least one of email or phone is required for duplicate detection.',
    });
  }

  try {
    const result = await processLead({ name, email, phone, company, source, customFields });
    return res.status(200).json(result);
  } catch (err) {
    logger.error('Lead routing failed', { error: err.message, stack: err.stack });
    // Return 202 not 500 — the lead is queued for retry, it's not lost
    return res.status(202).json({
      success: false,
      queued: true,
      message: 'Lead routing failed but has been queued for retry.',
      error: err.message,
    });
  }
});

// ── GET /health ───────────────────────────────────────────────────────────────

app.get('/health', (req, res) => {
  let dbStatus = 'ok';
  try {
    db.prepare('SELECT 1').get();
  } catch (err) {
    dbStatus = 'error: ' + err.message;
  }

  return res.status(200).json({
    status: 'ok',
    uptime_seconds: Math.floor(process.uptime()),
    db: dbStatus,
    timestamp: new Date().toISOString(),
  });
});

// ── GET /stats ────────────────────────────────────────────────────────────────

app.get('/stats', (req, res) => {
  const rrStats = getStats();
  const queueStats = getQueueStats();

  const recentLog = db.prepare(`
    SELECT id, timestamp, lead_email, action, routed_to_org, close_lead_id, error_message
    FROM routing_log
    ORDER BY id DESC
    LIMIT 10
  `).all();

  return res.status(200).json({
    round_robin: rrStats,
    retry_queue: queueStats,
    recent_decisions: recentLog,
  });
});

// ── GET /log ──────────────────────────────────────────────────────────────────

app.get('/log', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  const offset = parseInt(req.query.offset) || 0;

  const rows = db.prepare(`
    SELECT * FROM routing_log
    ORDER BY id DESC
    LIMIT ? OFFSET ?
  `).all(limit, offset);

  const total = db.prepare('SELECT COUNT(*) as cnt FROM routing_log').get();

  return res.status(200).json({
    total: total.cnt,
    limit,
    offset,
    data: rows,
  });
});

// ── 404 handler ───────────────────────────────────────────────────────────────

app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// ── Error handler ─────────────────────────────────────────────────────────────

app.use((err, req, res, next) => {
  logger.error('Unhandled error', { error: err.message, stack: err.stack });
  res.status(500).json({ error: 'Internal server error' });
});

// ── Start server ──────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 3100;

app.listen(PORT, () => {
  logger.info(`Lead router running on port ${PORT}`);
  startRetryWorker();
});

module.exports = app;
