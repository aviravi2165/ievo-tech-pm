'use strict';

/**
 * PUBLIC routes for the open Timesheet submission form — deliberately NO
 * authenticate(): anyone with the link can submit, no Specula account
 * needed. Same pattern as ai-learning's aiStoryPublicRoutes.js. Submissions
 * land directly as 'submitted' (user_id = NULL, source = 'public') since
 * there's no session to save a draft against — see
 * services/timesheetService.js's submitPublicWeek.
 */

const router = require('express').Router();
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const ctrl = require('../controllers/timesheetController');

// Generous on purpose: the whole office can share one public IP, so a tight
// per-IP limit would block colleagues. This only stops floods; the
// honeypot field handles bots.
const submitLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many timesheets submitted from this network in the last hour. Please try again later.' },
});

// Open to anyone, no login/cookies/tokens, so the app-wide CORS allow-list
// (for the logged-in app) doesn't apply here — answer any origin.
router.use(cors({ origin: true, methods: ['GET', 'POST', 'OPTIONS'], allowedHeaders: ['Content-Type'], credentials: false }));

router.get('/options', ctrl.publicFormOptions);
router.post('/', submitLimiter, ctrl.publicSubmit);

module.exports = router;
