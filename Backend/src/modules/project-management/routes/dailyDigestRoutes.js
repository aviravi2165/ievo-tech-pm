'use strict';

const router = require('express').Router();
const { authenticate, requireAdmin } = require('../../../middleware/auth');
const { runDailyDigestJob } = require('../services/dailyDigestService');

router.use(authenticate, requireAdmin);

// Manual trigger — lets an admin test/resend today's digest on demand
// instead of waiting for the 8 PM IST cron. Uses the same job, same
// DAILY_DIGEST_RECIPIENT, same delivery log as the scheduled run.
router.post('/daily-digest/run', async (req, res) => {
  try {
    const result = await runDailyDigestJob();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
