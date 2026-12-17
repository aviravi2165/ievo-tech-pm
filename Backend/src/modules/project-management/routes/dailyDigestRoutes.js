'use strict';

const router = require('express').Router();
const { authenticate, requireAdmin } = require('../../../middleware/auth');
const { runDailyDigestJob } = require('../services/dailyDigestService');

// FIX: this router is mounted bare at app.use('/api', dailyDigestRoutes) —
// a path-less router.use(authenticate, requireAdmin) here ran for EVERY
// /api/* request that fell through earlier, more specific mounts (not just
// this router's own /daily-digest/run route), 403'ing every non-admin call
// to anything mounted after project-management in modules/index.js
// (ai-learning, timesheet). Scoped to the one route it's actually meant to guard.

// Manual trigger — lets an admin test/resend today's digest on demand
// instead of waiting for the 8 PM IST cron. Uses the same job, same
// DAILY_DIGEST_RECIPIENT, same delivery log as the scheduled run.
router.post('/daily-digest/run', authenticate, requireAdmin, async (req, res) => {
  try {
    const result = await runDailyDigestJob();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
