'use strict';

const cron = require('node-cron');
const { runDailyDigestJob } = require('../services/dailyDigestService');

// Admin configuration — all from env, no code change needed to retune:
//   DAILY_DIGEST_ENABLED        'true' to turn the job on at all.
//   DAILY_DIGEST_RECIPIENT      fixed recipient email address.
//   DAILY_DIGEST_CRON_SCHEDULE  5-field cron expression, default 8:00 PM daily.
// Always evaluated in Asia/Kolkata regardless of the server's own OS
// timezone, so "8 PM" means 8 PM IST whether this runs on a US-hosted box
// or someone's laptop.
const ENABLED_ENV_VAR   = 'DAILY_DIGEST_ENABLED';
const SCHEDULE_ENV_VAR  = 'DAILY_DIGEST_CRON_SCHEDULE';
const RECIPIENT_ENV_VAR = 'DAILY_DIGEST_RECIPIENT';
const DEFAULT_SCHEDULE  = '0 20 * * *'; // 8:00 PM IST daily
const TIMEZONE          = 'Asia/Kolkata';

function startDailyDigestCron() {
  if (process.env[ENABLED_ENV_VAR] !== 'true') {
    console.log(`[dailyDigest] ${ENABLED_ENV_VAR} is not 'true' — daily digest cron is disabled.`);
    return null;
  }
  if (!process.env[RECIPIENT_ENV_VAR]) {
    console.error(`[dailyDigest] ${ENABLED_ENV_VAR} is true but ${RECIPIENT_ENV_VAR} is unset — daily digest cron is disabled.`);
    return null;
  }

  const schedule = process.env[SCHEDULE_ENV_VAR] || DEFAULT_SCHEDULE;
  if (!cron.validate(schedule)) {
    console.error(`[dailyDigest] ${SCHEDULE_ENV_VAR}="${schedule}" is not a valid cron expression — daily digest cron is disabled.`);
    return null;
  }

  const task = cron.schedule(schedule, () => {
    runDailyDigestJob().catch(err =>
      console.error('[dailyDigest] job run failed:', err.message)
    );
  }, { timezone: TIMEZONE });

  console.log(`[dailyDigest] cron scheduled: "${schedule}" (${TIMEZONE}) → ${process.env[RECIPIENT_ENV_VAR]}`);
  return task;
}

module.exports = { startDailyDigestCron };
