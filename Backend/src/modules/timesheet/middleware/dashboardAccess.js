'use strict';

// Gates the Timesheet leadership dashboard to the same group that can
// approve a locked project date change — admins ∪ pm_date_approvers — so
// the two permissions are defined in exactly one place and never drift.
const { isValidApprover } = require('../../project-management/services/dateChangeRequestService');

async function requireDashboardAccess(req, res, next) {
  try {
    const ok = await isValidApprover(req.user.userId);
    if (!ok) return res.status(403).json({ error: 'Dashboard access is limited to designated approvers.' });
    return next();
  } catch (err) { return next(err); }
}

module.exports = { requireDashboardAccess };
