/**
 * Timesheet Module — Weekly Internal Team Timesheet.
 *
 * Routes: /api/timesheet/* (in-app, logged in) and /api/public/timesheet/*
 * (open form, no login — see routes/timesheetPublicRoutes.js).
 *
 * Reuses the existing dept_master (Department Master) and pm_projects
 * (Project Master) tables for dropdowns — see services/timesheetService.js.
 */
const timesheetRoutes = require('./routes/timesheetRoutes');
const timesheetPublicRoutes = require('./routes/timesheetPublicRoutes');

// Registered before other modules' auth-guarded '/api' routers — see
// modules/index.js's registerAllModules.
function registerPublic(app) {
  app.use('/api/public/timesheet', timesheetPublicRoutes);
}

function register(app) {
  app.use('/api/timesheet', timesheetRoutes);
}

module.exports = { register, registerPublic };
