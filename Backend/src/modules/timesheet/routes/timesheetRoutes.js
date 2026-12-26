'use strict';

const router = require('express').Router();
const { authenticate } = require('../../../middleware/auth');
const { requireDashboardAccess } = require('../middleware/dashboardAccess');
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

// Lets the frontend ask up front whether to even show the Dashboard tab.
router.get('/dashboard/access', ctrl.getDashboardAccess);

// Leadership dashboard — restricted to the same people who can approve a
// locked project date change (admins ∪ pm_date_approvers): see
// dateChangeRequestService.isValidApprover, the single source of truth for
// that group so the two features never drift apart.
router.get('/dashboard/filters', requireDashboardAccess, ctrl.getDashboardFilters);
router.get('/dashboard/summary', requireDashboardAccess, ctrl.getDashboardSummary);

module.exports = router;
