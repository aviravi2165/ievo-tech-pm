'use strict';

const router = require('express').Router();
const { authenticate, requireAdmin } = require('../../../middleware/auth');
const ctrl = require('../controllers/timesheetController');

router.use(authenticate);

// Department/Project dropdowns, sourced live from the existing masters.
router.get('/meta', ctrl.getMeta);

// Caller's own timesheet for a given week, and their past weeks.
router.get('/mine', ctrl.getMine);
router.get('/mine/history', ctrl.getHistory);

// Save as Draft / Submit Weekly Timesheet — both upsert the week's header +
// entries; submit additionally locks it (see saveWeek's submitted-status guard).
router.post('/draft', ctrl.saveDraft);
router.post('/submit', ctrl.submit);

// Leadership dashboard — admin only.
router.get('/dashboard/filters', requireAdmin, ctrl.getDashboardFilters);
router.get('/dashboard/summary', requireAdmin, ctrl.getDashboardSummary);

module.exports = router;
