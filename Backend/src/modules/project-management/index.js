/**
 * Project Management Module
 *
 * Routes: /api/projects/* /api/phases/* /api/activities/* /api/tasks/* /api/templates/*
 *
 * Socket: reuses the existing Socket.io server from the messages module
 * via getIo() — no second Server instance created.
 */
const projectRoutes  = require('./routes/projectRoutes');
const projectGroupRoutes = require('./routes/projectGroupRoutes');
const phaseRoutes    = require('./routes/phaseRoutes');
const activityRoutes = require('./routes/activityRoutes');
const taskRoutes     = require('./routes/taskRoutes');
const templateRoutes = require('./routes/templateRoutes');
const reportRoutes   = require('./routes/reportRoutes');
const dateChangeRequestRoutes = require('./routes/dateChangeRequestRoutes');
const attendanceRoutes = require('./routes/attendanceRoutes');
const meetingAttendanceRoutes = require('./routes/meetingAttendanceRoutes');
const budgetRoutes = require('./routes/budgetRoutes');
const dailyDigestRoutes = require('./routes/dailyDigestRoutes');
const { initPmSocket, closePmSocket } = require('./socket/socketHandler');
const { startActivityInsightsCron } = require('./cron/activityInsightsCron');
const { startDailyDigestCron } = require('./cron/dailyDigestCron');

function register(app) {
  app.use('/api/projects',   projectRoutes);
  app.use('/api/project-groups', projectGroupRoutes);
  app.use('/api/phases',     phaseRoutes);
  app.use('/api/activities', activityRoutes);
  app.use('/api/tasks',      taskRoutes);
  app.use('/api/templates',  templateRoutes);
  // Report chat (/api/projects/:id/report*) + DPR (/api/dpr/*). Mounted at
  // /api; its report paths fall through cleanly after projectRoutes since
  // /projects/:id/report is two segments past /projects, not matched by
  // projectRoutes' own /:id route.
  app.use('/api', reportRoutes);
  // Date-change approval requests (/api/date-requests*) — the "locked
  // date needs approval" feature, shared by project/phase/activity/task.
  app.use('/api', dateChangeRequestRoutes);
  // Attendance (/api/projects/:id/attendance*) — self check-in + Manager/
  // admin overrides, one row per (project, member, date). Superseded in the
  // UI by meetingAttendanceRoutes below, but left mounted/untouched so no
  // existing data or integration breaks.
  app.use('/api', attendanceRoutes);
  // Meeting/session-based Attendance (/api/projects/:id/meetings*) — the
  // current Attendance tab. Every attendance record belongs to a specific
  // meeting (title + date), not just a bare date.
  app.use('/api', meetingAttendanceRoutes);
  app.use('/api', budgetRoutes);
  app.use('/api', dailyDigestRoutes);
}

/**
 * Called after ALL modules are registered and the messages socket is live.
 * Does not need httpServer — piggybacks on the shared io instance.
 */
function initRealtime() {
  initPmSocket();
}

/**
 * Called once after the server is listening. Posts periodic task-insight
 * summaries into each PM Activity's group chat — see
 * services/activityInsightsService.js. No-ops (logs and returns) if
 * ACTIVITY_INSIGHTS_CRON_SCHEDULE isn't configured.
 */
function initCron() {
  startActivityInsightsCron();
  startDailyDigestCron();
}

module.exports = { register, initRealtime, initCron };