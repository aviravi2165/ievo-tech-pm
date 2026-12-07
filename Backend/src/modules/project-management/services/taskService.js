'use strict';

const { getPool, withTransaction, sql } = require('../../../config/db');
const audit = require('./auditService');
const taskProofs = require('./taskProofService');
const projectFlags = require('./projectFlagService');
const { resolveUnblocked, blockIfNeeded, isBlocked, isInactive, reevaluateDependents } = require('./dependencyService');
const { getActivityProgress, getPhaseProgress, deriveStatus, getActivityHasActiveWork, getPhaseHasActiveWork } = require('./progressService');
const { getEffectiveActivityRole } = require('./roleService');
const { broadcastStatusChanged, broadcastUnblocked, broadcastAssignmentRequest, broadcastAssignmentResponded, broadcastProgressUpdated } = require('../socket/socketHandler');
const pmChatService = require('./pmChatService');
const dateChangeRequestService = require('./dateChangeRequestService');

// ── Helpers ───────────────────────────────────────────────────────────────────

function parseIdList(val) {
  if (!val) return [];
  return String(val).split(',').filter(Boolean).map(Number);
}

function parseJsonArray(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val;
  try { return JSON.parse(val); } catch { return []; }
}

// ── Weightage ────────────────────────────────────────────────────────────────
//
// Mirrors activityService's/phaseService's Weightage sections, one more
// level down: each Task's weightage is its share (1-100) of its parent
// Activity's progress (see progressService.weightedProgress). The 100%
// budget is enforced here, at write time, on every create/update.
async function getActivityWeightageTotal(activityId, excludeTaskId = null) {
  const pool = await getPool();
  const req = pool.request().input('activityId', sql.Int, activityId);
  let excludeClause = '';
  if (excludeTaskId) {
    req.input('excludeTaskId', sql.Int, excludeTaskId);
    excludeClause = 'AND task_id <> @excludeTaskId';
  }
  const result = await req.query(`
    SELECT COALESCE(SUM(weightage), 0) AS total
    FROM pm_tasks
    WHERE activity_id=@activityId AND is_deleted=0 AND is_active=1 ${excludeClause}
  `);
  return Number(result.recordset[0]?.total || 0);
}

async function validateTaskWeightage(activityId, weightage, excludeTaskId = null) {
  const w = Number(weightage);
  if (Number.isNaN(w) || w < 1 || w > 100) {
    const e = new Error('Weightage must be a number between 1 and 100'); e.statusCode = 400; throw e;
  }
  const existingTotal = await getActivityWeightageTotal(activityId, excludeTaskId);
  const projected = Math.round((existingTotal + w) * 100) / 100;
  if (projected > 100.001) {
    const remaining = Math.max(0, Math.round((100 - existingTotal) * 100) / 100);
    const e = new Error(`Total task weightage for this activity can't exceed 100% — ${existingTotal}% already assigned, ${remaining}% remaining.`);
    e.statusCode = 400; throw e;
  }
}

// Task statuses: To Do / Ongoing / Complete / Blocked
// (In Progress → Ongoing, Done → Complete, In Review removed)
const DONE_STATUS = 'Complete';

// ── Fetch tasks ───────────────────────────────────────────────────────────────

async function getTasksForActivity(activityId, userId) {
  const pool = await getPool();
  const proofCountSql = (await taskProofs.proofsTableExists())
    ? '(SELECT COUNT(*) FROM pm_task_proofs pr WHERE pr.task_id = t.task_id)'
    : '0';
  const result = await pool.request()
    .input('activityId', sql.Int, activityId)
    .input('userId', sql.UniqueIdentifier, userId)
    .query(`
      SELECT t.task_id       AS taskId,
             t.activity_id  AS activityId,
             t.name, t.description, t.priority, t.status, t.weightage,
             t.start_date    AS startDate,
             t.due_date      AS dueDate,
             t.estimated_hours AS estimatedHours,
             t.created_at   AS createdAt,
             ${proofCountSql} AS proofCount,
             pa.status AS parentActivityStatus, pph.status AS parentPhaseStatus,
             t.is_active AS ownIsActive, pa.is_active AS parentActivityActive, pph.is_active AS parentPhaseActive,
             pproj.is_active AS parentProjectActive,
             ptt.conversation_id AS chatConversationId,
             -- Unread dot for the row's own chat icon — see the matching
             -- comment in activityService.getActivitiesForPhase for why
             -- this is separate from (and broader than) the global unread
             -- badge: scoped to this one thread, and counts system
             -- messages too.
             CAST(CASE WHEN ptt.conversation_id IS NOT NULL AND EXISTS (
               SELECT 1 FROM comm_messages cm
               LEFT JOIN comm_participants cp ON cp.conversation_id = cm.conversation_id AND cp.user_id = @userId
               WHERE cm.conversation_id = ptt.conversation_id
                 AND cm.is_deleted = 0
                 AND (cm.sender_id IS NULL OR cm.sender_id <> @userId)
                 AND cm.sent_at > COALESCE(cp.joined_at, '1753-01-01')
                 AND NOT EXISTS (SELECT 1 FROM comm_read_receipts rr WHERE rr.message_id = cm.message_id AND rr.user_id = @userId)
             ) THEN 1 ELSE 0 END AS BIT) AS hasUnreadChat,
             CASE WHEN t.due_date < CAST(GETDATE() AS DATE) AND t.status <> 'Complete'
                  THEN CAST(1 AS BIT) ELSE CAST(0 AS BIT) END AS isOverdue,
             -- Accepted assignees (confirmed participants)
             (
               SELECT CAST(r.assignee_id AS NVARCHAR(36)) AS userId,
                      COALESCE(NULLIF(TRIM(CONCAT(u.first_name,' ',u.last_name)),''), u.email) AS name,
                      r.status AS requestStatus
               FROM pm_task_assignment_requests r
               LEFT JOIN auth_users u ON u.user_id = r.assignee_id
               WHERE r.task_id = t.task_id AND r.status = 'Accepted'
               FOR JSON PATH
             ) AS assignees,
             -- All requests (for showing pending/declined badges)
             (
               SELECT CAST(r.assignee_id AS NVARCHAR(36)) AS userId,
                      COALESCE(NULLIF(TRIM(CONCAT(u.first_name,' ',u.last_name)),''), u.email) AS name,
                      r.status AS requestStatus,
                      r.request_id AS requestId
               FROM pm_task_assignment_requests r
               LEFT JOIN auth_users u ON u.user_id = r.assignee_id
               WHERE r.task_id = t.task_id
               FOR JSON PATH
             ) AS allRequests,
             (
               SELECT STRING_AGG(CAST(depends_on_task_id AS VARCHAR(20)), ',')
               FROM pm_task_deps WHERE task_id = t.task_id
             ) AS dependsOn,
             -- Whether a chat thread already exists for this task (frontend uses this
             -- to decide whether to show "Open Chat" vs "Chat available once assigned")
             (
               SELECT CAST(CASE WHEN EXISTS (SELECT 1 FROM pm_task_threads WHERE task_id = t.task_id) THEN 1 ELSE 0 END AS BIT)
             ) AS hasThread,
             -- Actual completion: the latest status_changed -> Complete audit
             -- row (a reopened-then-recompleted task keeps its newest one).
             CASE WHEN t.status = 'Complete' THEN done.changed_at END AS completedAt,
             CASE WHEN t.status = 'Complete' THEN
               COALESCE(NULLIF(TRIM(CONCAT(du.first_name,' ',du.last_name)),''), du.email) END AS completedByName,
             -- When the LAST prerequisite was completed = when this task's
             -- blocker actually cleared. NULL while any prerequisite is open.
             (
               SELECT CASE WHEN COUNT(*) = COUNT(pc.completedAt) THEN MAX(pc.completedAt) END
               FROM pm_task_deps d
               INNER JOIN pm_tasks pt ON pt.task_id = d.depends_on_task_id AND pt.is_deleted = 0
               OUTER APPLY (
                 SELECT CASE WHEN pt.status = 'Complete' THEN MAX(al.changed_at) END AS completedAt
                 FROM pm_audit_log al
                 WHERE al.entity_type = 'task' AND al.entity_id = pt.task_id
                   AND al.action = 'status_changed' AND al.field_changed = 'status' AND al.new_value = 'Complete'
               ) pc
               WHERE d.task_id = t.task_id
             ) AS prereqsDoneAt
      FROM pm_tasks t
      INNER JOIN pm_activities pa ON pa.activity_id = t.activity_id
      INNER JOIN pm_phases     pph ON pph.phase_id  = pa.phase_id
      INNER JOIN pm_projects   pproj ON pproj.project_id = pph.project_id
      LEFT JOIN pm_task_threads ptt ON ptt.task_id = t.task_id
      OUTER APPLY (
        SELECT TOP 1 al.changed_at, al.user_id
        FROM pm_audit_log al
        WHERE al.entity_type = 'task' AND al.entity_id = t.task_id
          AND al.action = 'status_changed' AND al.field_changed = 'status' AND al.new_value = 'Complete'
        ORDER BY al.changed_at DESC
      ) done
      LEFT JOIN auth_users du ON du.user_id = done.user_id
      WHERE t.activity_id = @activityId AND t.is_deleted = 0
      ORDER BY t.is_active DESC, t.created_at
    `);

  const healthy = await projectFlags.isHealthy({ activityId });   // marked healthy: no task reads as overdue
  return result.recordset.map(r => {
    // Cascade blocking: a task under a Blocked Activity or Phase reads as
    // Blocked too, until that ancestor's own dependency resolves — same rule
    // as blockIfNeeded/resolveUnblocked apply at their own level, just
    // reflected downward at read time instead of writing every descendant row.
    const cascadeBlocked = r.status !== 'Complete'
      && (r.parentActivityStatus === 'Blocked' || r.parentPhaseStatus === 'Blocked');
    // Cascade: a task under an inactive Activity, Phase, or Project (or
    // itself deactivated) reads as inactive too, frozen until reactivated.
    const cascadeInactive = r.ownIsActive === false
      || r.parentActivityActive === false
      || r.parentPhaseActive === false
      || r.parentProjectActive === false;
    const { parentActivityStatus, parentPhaseStatus, ownIsActive, parentActivityActive, parentPhaseActive, parentProjectActive, ...rest } = r;
    return {
      ...rest,
      assignees:   parseJsonArray(r.assignees),
      allRequests: parseJsonArray(r.allRequests),
      dependsOn:   parseIdList(r.dependsOn),
      status:      cascadeBlocked ? 'Blocked' : r.status,
      isActive:    !cascadeInactive,
      ...(healthy ? { isOverdue: false } : {}),
    };
  });
}

// ── Create task + send assignment requests ────────────────────────────────────
//
// When a manager creates a task and selects assignees, each one gets an
// assignment REQUEST (status = Pending) — not a direct insert into
// pm_task_assignees. The request appears on the assignee's Dashboard.
// pm_task_assignees is no longer written here; accepted requests populate
// pm_activity_members (via acceptAssignmentRequest below).
//
// A task's Shared/CC chat thread is created immediately, seeded with the
// creator + the Activity's Manager(s) — assignees are added to it (and to
// the Activity's group thread) once they actually accept, in
// acceptAssignmentRequest.

async function createTask(activityId, projectId, userId, body) {
  const { name, description, priority = 'Medium', startDate, dueDate, estimatedHours, assigneeIds = [], weightage } = body;
  if (!name?.trim()) { const e = new Error('Task name required'); e.statusCode = 400; throw e; }
  if (name.trim().length > 200) { const e = new Error('Task name must be 200 characters or fewer'); e.statusCode = 400; throw e; }
  if (weightage === undefined || weightage === null || weightage === '') {
    const e = new Error('Task weightage is required'); e.statusCode = 400; throw e;
  }

  // A fully allocated Activity is closed to additional Tasks altogether.
  // Checking this independently of the submitted weightage prevents callers
  // from bypassing the 100% lock by creating a Task with weightage=null.
  const assignedWeightage = await getActivityWeightageTotal(activityId);
  if (assignedWeightage >= 99.999) {
    const e = new Error("This Activity's task weightage is fully allocated (100%). Lower an existing Task's weightage before adding another Task.");
    e.statusCode = 409; throw e;
  }

  await validateTaskWeightage(activityId, weightage);

  // Refuse to create work under something that's Blocked — this was
  // previously unenforced, so a Task could be added (and even marked
  // Complete) inside an Activity/Phase still waiting on an unresolved
  // dependency, making the block meaningless.
  const pool = await getPool();
  const parentResult = await pool.request()
    .input('activityId', sql.Int, activityId)
    .query(`SELECT a.status AS activityStatus, a.is_active AS activityActive, a.planned_start AS plannedStart, ph.phase_id AS phaseId FROM pm_activities a INNER JOIN pm_phases ph ON ph.phase_id=a.phase_id WHERE a.activity_id=@activityId`);
  const parent = parentResult.recordset[0];
  if (!parent) { const e = new Error('Activity not found'); e.statusCode = 404; throw e; }
  // A task can't be scheduled to start before its own parent Activity is
  // even planned to start — mirrors how the Timeline visually clamps a
  // task's bar to its parent's range, but enforced at write time so the
  // underlying data doesn't drift out of sync with what the UI shows.
  if (startDate && parent.plannedStart && new Date(startDate) < new Date(parent.plannedStart)) {
    const e = new Error("Task start date can't be before its Activity's planned start date.");
    e.statusCode = 400; throw e;
  }
  if (startDate && dueDate && new Date(dueDate) < new Date(startDate)) {
    const e = new Error("Task due date can't be before its start date."); e.statusCode = 400; throw e;
  }
  if (parent.activityStatus === 'Blocked') {
    const e = new Error('This Activity is blocked by an unresolved dependency — resolve it before adding tasks.');
    e.statusCode = 409; throw e;
  }
  if (await isBlocked('phase', parent.phaseId)) {
    const e = new Error('This Phase is blocked by an unresolved dependency — resolve it before adding tasks.');
    e.statusCode = 409; throw e;
  }
  if (parent.activityActive === false) {
    const e = new Error('This Activity is inactive — reactivate it before adding tasks.');
    e.statusCode = 409; throw e;
  }
  if (await isInactive('phase', parent.phaseId) || await isInactive('project', projectId)) {
    const e = new Error('This Phase is inactive — reactivate it before adding tasks.');
    e.statusCode = 409; throw e;
  }

  // Refuse to assign a task to an explicit Viewer — Viewer means read-only
  // by design (see roleService.js's inheritance rule), and the UI/backend
  // never coordinated on what happens if one gets assigned anyway: they'd
  // accept, get auto-added to pm_activity_members as 'Employee' (since they
  // had no existing activity-level row), which flips activity.myRole to
  // 'Employee' and makes the status dropdown render as editable in the UI —
  // but the actual status-change route still checks their PROJECT-level
  // role, which is still 'Viewer', so every attempt would silently 403.
  // Better to refuse the assignment up front with a clear message than let
  // a Manager create that dead-end for someone.
  for (const uid of [...new Set(assigneeIds)]) {
    const effective = await getEffectiveActivityRole(uid, activityId);
    if (effective.role === 'Viewer') {
      const e = new Error('Cannot assign a task to a Viewer — they have read-only access. Change their role first if they need to work on this.');
      e.statusCode = 400; throw e;
    }
  }

  let task;
  await withTransaction(async (req) => {
    const result = await req()
      .input('activityId',     sql.Int,              activityId)
      .input('name',           sql.NVarChar(200),    name.trim())
      .input('description',    sql.NVarChar(sql.MAX),description || null)
      .input('priority',       sql.NVarChar(20),     priority)
      .input('startDate',      sql.Date,             startDate || null)
      .input('dueDate',        sql.Date,             dueDate || null)
      .input('estimatedHours', sql.Decimal(5, 1),    estimatedHours || null)
      .input('userId',         sql.UniqueIdentifier, userId)
      .input('weightage',      sql.Decimal(5, 2),    Number(weightage))
      .query(`
        INSERT INTO pm_tasks (activity_id, name, description, priority, start_date, due_date, estimated_hours, created_by, weightage)
        OUTPUT INSERTED.task_id AS taskId, INSERTED.name, INSERTED.status
        VALUES (@activityId, @name, @description, @priority, @startDate, @dueDate, @estimatedHours, @userId, @weightage)
      `);
    task = result.recordset[0];

    // Send an assignment request to each chosen assignee
    for (const uid of [...new Set(assigneeIds)]) {
      // (task_id, assignee_id) is UNIQUE, so a brand-new task can only ever
      // hit the INSERT branch here — but this same guard pattern is reused
      // for re-requests too (see sendAssignmentRequest below), where a
      // previously Declined row already exists. Re-opening it back to
      // Pending instead of a bare "IF NOT EXISTS ... INSERT" silent no-op
      // is what actually lets a Manager re-request someone who declined —
      // previously that no-op meant nothing happened, no error, no new
      // Pending card, with no indication to the Manager that it failed.
      await req()
        .input('taskId',      sql.Int,              task.taskId)
        .input('assigneeId',  sql.UniqueIdentifier, uid)
        .input('requestedBy', sql.UniqueIdentifier, userId)
        .query(`
          IF NOT EXISTS (
            SELECT 1 FROM pm_task_assignment_requests
            WHERE task_id = @taskId AND assignee_id = @assigneeId
          )
            INSERT INTO pm_task_assignment_requests (task_id, assignee_id, requested_by)
            VALUES (@taskId, @assigneeId, @requestedBy)
          ELSE
            UPDATE pm_task_assignment_requests
            SET status = 'Pending', requested_by = @requestedBy, created_at = sysdatetimeoffset(), responded_at = NULL
            WHERE task_id = @taskId AND assignee_id = @assigneeId AND status = 'Declined'
        `);
    }
  });

  // Notify assignees via socket so their future Dashboard badge updates live
  for (const uid of assigneeIds) {
    broadcastAssignmentRequest(uid, { taskId: task.taskId, taskName: task.name, projectId });
  }

  await audit.log({ entityType:'task', entityId:task.taskId, projectId, userId, action:'created', fieldChanged:'name', newValue:name.trim() });

  // Seed the task's chat thread now (creator + Activity Manager(s)). Assignees
  // join once they accept — see acceptAssignmentRequest.
  await pmChatService.ensureTaskThread(task.taskId);

  return { ...task, allRequests: assigneeIds.map(uid => ({ userId: uid, requestStatus: 'Pending' })) };
}

// ── Fetch pending assignment requests for a user ──────────────────────────────
// Called by the Dashboard module — returns everything the user needs to
// render a "you've been assigned to task X in project Y — accept / decline?"
// card.

async function getMyAssignmentRequests(userId) {
  const pool = await getPool();
  const result = await pool.request()
    .input('userId', sql.UniqueIdentifier, userId)
    .query(`
      SELECT
        r.request_id    AS requestId,
        r.task_id       AS taskId,
        r.status,
        r.created_at    AS createdAt,
        r.responded_at  AS respondedAt,
        t.name          AS taskName,
        t.description   AS taskDescription,
        t.priority,
        t.due_date      AS dueDate,
        t.status        AS taskStatus,
        -- activity
        a.activity_id   AS activityId,
        a.name          AS activityName,
        -- phase
        ph.phase_id     AS phaseId,
        ph.name         AS phaseName,
        -- project
        p.project_id    AS projectId,
        p.name          AS projectName,
        -- requested by
        COALESCE(NULLIF(TRIM(CONCAT(u.first_name,' ',u.last_name)),''), u.email) AS requestedByName
      FROM pm_task_assignment_requests r
      INNER JOIN pm_tasks      t  ON t.task_id      = r.task_id
      INNER JOIN pm_activities a  ON a.activity_id  = t.activity_id
      INNER JOIN pm_phases     ph ON ph.phase_id    = a.phase_id
      INNER JOIN pm_projects   p  ON p.project_id   = ph.project_id
      INNER JOIN auth_users    u  ON u.user_id       = r.requested_by
      WHERE r.assignee_id = @userId
        AND t.is_deleted  = 0
        AND a.is_deleted  = 0
        AND ph.is_deleted = 0
        AND p.is_deleted  = 0
      ORDER BY r.created_at DESC
    `);
  return result.recordset;
}

// ── Accept / Decline request ──────────────────────────────────────────────────

async function acceptAssignmentRequest(requestId, userId) {
  const pool = await getPool();

  // Load the request (verify it belongs to this user and is still Pending)
  const reqResult = await pool.request()
    .input('requestId', sql.Int,              requestId)
    .input('userId',    sql.UniqueIdentifier, userId)
    .query(`
      SELECT r.request_id, r.task_id, r.status, t.activity_id, ph.project_id
      FROM pm_task_assignment_requests r
      INNER JOIN pm_tasks      t  ON t.task_id     = r.task_id
      INNER JOIN pm_activities a  ON a.activity_id = t.activity_id
      INNER JOIN pm_phases     ph ON ph.phase_id   = a.phase_id
      WHERE r.request_id = @requestId AND r.assignee_id = @userId
    `);

  const row = reqResult.recordset[0];
  if (!row) { const e = new Error('Request not found'); e.statusCode = 404; throw e; }
  if (row.status !== 'Pending') { const e = new Error('Request already responded to'); e.statusCode = 400; throw e; }

  // BUG: a user with an INHERITED higher role (project/phase Manager, with
  // no explicit row of their own on this specific activity) who accepts a
  // task here used to get an explicit 'Employee' row inserted below purely
  // because "no existing row" — but per roleService's inheritance rule, an
  // explicit activity-level row always wins over an inherited one,
  // regardless of rank. That silently downgraded a project Manager to
  // Employee on that one activity, hiding every Manager-only action
  // (Delete/Chat/Members/Prerequisites) there while leaving every sibling
  // activity (where they never happened to accept a task) unaffected —
  // exactly the "identical activities, one has no icons" report. Only
  // insert the Employee row when the user has no effective access at all
  // yet (nothing to preserve); skip it entirely if they already have
  // Employee-or-above access via inheritance so there's no explicit row to
  // shadow their real (possibly higher) role.
  const effectiveBefore = await getEffectiveActivityRole(userId, row.activity_id);
  const needsExplicitRow = !effectiveBefore.role || effectiveBefore.role === 'Viewer';

  await withTransaction(async (req) => {
    // Mark request as Accepted
    await req()
      .input('requestId', sql.Int,              requestId)
      .input('userId',    sql.UniqueIdentifier, userId)
      .query(`
        UPDATE pm_task_assignment_requests
        SET status = 'Accepted', responded_at = SYSDATETIMEOFFSET()
        WHERE request_id = @requestId AND assignee_id = @userId
      `);

    // Insert confirmed assignee into pm_task_assignees (the live lookup table)
    await req()
      .input('taskId', sql.Int,              row.task_id)
      .input('userId', sql.UniqueIdentifier, userId)
      .query(`
        IF NOT EXISTS (SELECT 1 FROM pm_task_assignees WHERE task_id = @taskId AND user_id = @userId)
          INSERT INTO pm_task_assignees (task_id, user_id) VALUES (@taskId, @userId)
      `);

    // Auto-add accepted user to the activity's member roster as Employee —
    // but only when they had no effective access there at all (see
    // effectiveBefore/needsExplicitRow above). Skipping this for anyone who
    // already has Employee-or-above access via phase/project inheritance is
    // what actually prevents the downgrade the old comment claimed to
    // already handle — an explicit row here always wins over an inherited
    // one, so creating one for someone who's already a Manager by
    // inheritance would silently demote them on this one activity.
    if (needsExplicitRow) {
      await req()
        .input('activityId', sql.Int,              row.activity_id)
        .input('userId',     sql.UniqueIdentifier, userId)
        .query(`
          IF NOT EXISTS (SELECT 1 FROM pm_activity_members WHERE activity_id = @activityId AND user_id = @userId)
            INSERT INTO pm_activity_members (activity_id, user_id, role) VALUES (@activityId, @userId, 'Employee')
        `);
    }

    // Also ensure they're in pm_members as a project Member (so they can see the project)
    await req()
      .input('projectId', sql.Int,              row.project_id)
      .input('userId',    sql.UniqueIdentifier, userId)
      .query(`
        IF NOT EXISTS (SELECT 1 FROM pm_members WHERE project_id = @projectId AND user_id = @userId)
          INSERT INTO pm_members (project_id, user_id, role) VALUES (@projectId, @userId, 'Member')
      `);
  });

  await audit.log({ entityType:'task', entityId:row.task_id, projectId:row.project_id, userId, action:'assignment_accepted' });

  // Fully auto-sync: they now show up in both the task's Shared chat and
  // the Activity's group chat.
  await pmChatService.onAssigneeAccepted(row.task_id, row.activity_id);

  // Live-update anyone viewing this project (e.g. a Manager with TaskItem's
  // assignee panel open) instead of requiring their next manual refetch —
  // accept/decline previously emitted no socket event at all.
  broadcastAssignmentResponded(row.project_id, { taskId: row.task_id, assigneeId: userId, status: 'Accepted' });

  return { requestId, status: 'Accepted', taskId: row.task_id };
}

async function declineAssignmentRequest(requestId, userId) {
  const pool = await getPool();

  const reqResult = await pool.request()
    .input('requestId', sql.Int,              requestId)
    .input('userId',    sql.UniqueIdentifier, userId)
    .query(`
      SELECT r.request_id, r.task_id, r.status, ph.project_id
      FROM pm_task_assignment_requests r
      INNER JOIN pm_tasks      t  ON t.task_id     = r.task_id
      INNER JOIN pm_activities a  ON a.activity_id = t.activity_id
      INNER JOIN pm_phases     ph ON ph.phase_id   = a.phase_id
      WHERE r.request_id = @requestId AND r.assignee_id = @userId
    `);

  const row = reqResult.recordset[0];
  if (!row) { const e = new Error('Request not found'); e.statusCode = 404; throw e; }
  if (row.status !== 'Pending') { const e = new Error('Request already responded to'); e.statusCode = 400; throw e; }

  await pool.request()
    .input('requestId', sql.Int,              requestId)
    .input('userId',    sql.UniqueIdentifier, userId)
    .query(`
      UPDATE pm_task_assignment_requests
      SET status = 'Declined', responded_at = SYSDATETIMEOFFSET()
      WHERE request_id = @requestId AND assignee_id = @userId
    `);

  await audit.log({ entityType:'task', entityId:row.task_id, projectId:row.project_id, userId, action:'assignment_declined' });
  // Nothing to sync in chat — a Pending request was never added to either thread.
  broadcastAssignmentResponded(row.project_id, { taskId: row.task_id, assigneeId: userId, status: 'Declined' });
  return { requestId, status: 'Declined', taskId: row.task_id };
}

// ── Update / Delete task ──────────────────────────────────────────────────────

const TASK_FIELD_TYPES = {
  name:            sql.NVarChar(200),
  description:     sql.NVarChar(sql.MAX),
  priority:        sql.NVarChar(20),
  start_date:      sql.Date,
  due_date:        sql.Date,
  estimated_hours: sql.Decimal(5, 1),
  weightage:       sql.Decimal(5, 2),
};

async function updateTask(taskId, projectId, userId, body, isAdmin = false) {
  if (await isInactive('task', taskId) || await isInactive('project', projectId)) {
    const e = new Error('This Task is inactive — reactivate it before making changes.');
    e.statusCode = 409; throw e;
  }
  // Once a start/due date is set, only an admin can change it directly —
  // anyone else must go through a date-change approval request.
  await dateChangeRequestService.assertDateFieldsAllowed('task', taskId,
    { startDate: body.startDate, dueDate: body.dueDate }, isAdmin, projectId);
  if (body.weightage === null || body.weightage === '') {
    const e = new Error('Task weightage is required'); e.statusCode = 400; throw e;
  }
  if (body.weightage !== undefined) {
    const pool0c = await getPool();
    const actRes = await pool0c.request().input('taskId', sql.Int, taskId)
      .query(`SELECT activity_id AS activityId FROM pm_tasks WHERE task_id=@taskId`);
    const activityId = actRes.recordset[0]?.activityId;
    await validateTaskWeightage(activityId, body.weightage, taskId);
  }
  // Description is view-only for assignees, editable only by a Manager
  // (Activity/Phase/Project, by the same effective-role hierarchy used
  // everywhere else) — this route is otherwise only gated by the generic
  // "requireRole('Member')" at the router level, which doesn't distinguish
  // an assignee from a Manager, so without this check any project Member
  // could edit the description via a direct API call even though the
  // frontend now hides that ability from assignees.
  // isAdmin bypasses this the same way it bypasses everywhere else in PM —
  // getEffectiveActivityRole itself has no admin awareness (it only knows
  // about pm_activity_members/pm_phase_members/pm_members rows, none of
  // which an admin has), so without this an admin editing a description
  // got the same 403 a regular Member would.
  if (body.description !== undefined && !isAdmin) {
    const pool0 = await getPool();
    const actResult = await pool0.request()
      .input('taskId', sql.Int, taskId)
      .query(`SELECT activity_id AS activityId FROM pm_tasks WHERE task_id=@taskId`);
    const activityId = actResult.recordset[0]?.activityId;
    const effective = activityId ? await getEffectiveActivityRole(userId, activityId) : { role: null };
    if (effective.role !== 'Manager') {
      const e = new Error('Only a Manager can edit the task description.');
      e.statusCode = 403; throw e;
    }
  }
  if (body.startDate !== undefined && body.startDate) {
    const pool1 = await getPool();
    const parentResult = await pool1.request()
      .input('taskId', sql.Int, taskId)
      .query(`SELECT a.planned_start AS plannedStart FROM pm_tasks t INNER JOIN pm_activities a ON a.activity_id=t.activity_id WHERE t.task_id=@taskId`);
    const plannedStart = parentResult.recordset[0]?.plannedStart;
    if (plannedStart && new Date(body.startDate) < new Date(plannedStart)) {
      const e = new Error("Task start date can't be before its Activity's planned start date.");
      e.statusCode = 400; throw e;
    }
  }
  if (body.name !== undefined) {
    if (!body.name.trim()) { const e = new Error('Task name required'); e.statusCode = 400; throw e; }
    if (body.name.trim().length > 200) { const e = new Error('Task name must be 200 characters or fewer'); e.statusCode = 400; throw e; }
  }
  if (body.startDate !== undefined || body.dueDate !== undefined) {
    const pool2 = await getPool();
    const cur = await pool2.request().input('taskId', sql.Int, taskId)
      .query(`SELECT start_date AS startDate, due_date AS dueDate FROM pm_tasks WHERE task_id=@taskId`);
    const row0 = cur.recordset[0] || {};
    const effStart = body.startDate !== undefined ? body.startDate : row0.startDate;
    const effDue   = body.dueDate   !== undefined ? body.dueDate   : row0.dueDate;
    if (effStart && effDue && new Date(effDue) < new Date(effStart)) {
      const e = new Error("Task due date can't be before its start date."); e.statusCode = 400; throw e;
    }
  }
  const fields = {};
  if (body.name           !== undefined) fields.name            = body.name.trim();
  if (body.description    !== undefined) fields.description     = body.description;
  if (body.priority       !== undefined) fields.priority        = body.priority;
  if (body.startDate      !== undefined) fields.start_date      = body.startDate;
  if (body.dueDate        !== undefined) fields.due_date        = body.dueDate;
  if (body.estimatedHours !== undefined) fields.estimated_hours = body.estimatedHours;
  if (body.weightage      !== undefined) fields.weightage       = Number(body.weightage);
  const keys = Object.keys(fields);
  if (keys.length) {
    const pool = await getPool();
    const req  = pool.request().input('taskId', sql.Int, taskId);
    const set  = keys.map((k, i) => { const ph = `f${i}`; req.input(ph, TASK_FIELD_TYPES[k], fields[k]); return `${k}=@${ph}`; }).join(', ');
    await req.query(`UPDATE pm_tasks SET ${set} WHERE task_id=@taskId`);
    for (const key of keys) await audit.log({ entityType:'task', entityId:taskId, projectId, userId, action:'updated', fieldChanged:key, newValue:fields[key] });
  }
  return { taskId, ...fields };
}

async function updateTaskStatus(taskId, projectId, userId, newStatus, projectRole, isAdmin = false) {
  const pool = await getPool();
  const cur = await pool.request()
    .input('taskId', sql.Int,              taskId)
    .input('userId', sql.UniqueIdentifier, userId)
    .query(`
      SELECT t.status, t.activity_id AS activityId, a.phase_id AS phaseId, a.status AS activityStatus,
        CAST(CASE WHEN EXISTS(SELECT 1 FROM pm_task_assignees WHERE task_id=@taskId AND user_id=@userId)
             THEN 1 ELSE 0 END AS BIT) AS isAssigned
      FROM pm_tasks t
      INNER JOIN pm_activities a ON a.activity_id = t.activity_id
      WHERE t.task_id=@taskId AND t.is_deleted=0
    `);
  if (!cur.recordset[0]) { const e = new Error('Task not found'); e.statusCode = 404; throw e; }
  const { status: oldStatus, activityId, phaseId, activityStatus } = cur.recordset[0];

  // Entity-level check, not just the flat project role — a project Manager
  // (or anyone) explicitly downgraded to Viewer on THIS task's Activity must
  // stay read-only there, same as everywhere else Viewer is enforced in this
  // file (see createTask's assignee guard above). requireRole('Member') at
  // the route level only ever checked the coarse project-wide role, so an
  // explicit Activity-level Viewer override previously had no effect at all
  // on this endpoint — a project Manager downgraded on one Activity could
  // still freely change status on every task in it via direct API call, even
  // though the UI (correctly) showed them as read-only there.
  if (!isAdmin) {
    const effective = await getEffectiveActivityRole(userId, activityId);
    if (effective.role === 'Viewer') {
      const e = new Error('You have read-only access to this task.'); e.statusCode = 403; throw e;
    }
  }
  if (projectRole === 'Member' && !cur.recordset[0].isAssigned) {
    const e = new Error('Members can only update their own assigned tasks'); e.statusCode = 403; throw e;
  }

  // Refuse to change the status of a task sitting inside something that's
  // currently Blocked (Activity or Phase) — it cascades down until the
  // ancestor's own dependency resolves. Previously only marking a task
  // Complete was guarded, so a task could still be moved to Ongoing (or any
  // other status) underneath a Blocked Activity/Phase with the block having
  // no real effect on it.
  if (activityStatus === 'Blocked') {
    const e = new Error('This task\'s Activity is blocked by an unresolved dependency — resolve it before changing status.');
    e.statusCode = 409; throw e;
  }
  if (await isBlocked('phase', phaseId)) {
    const e = new Error('This task\'s Phase is blocked by an unresolved dependency — resolve it before changing status.');
    e.statusCode = 409; throw e;
  }

  // Task's OWN prerequisite dependencies — this is the actual enforcement
  // point that was missing. blockIfNeeded/resolveUnblocked only maintain
  // the task's `status` column as a best-effort reflection of the
  // dependency graph (and only catch the transition at the moment a dep is
  // added/removed) — nothing previously stopped a manual status change
  // (e.g. via the dropdown, or a direct API call) from moving a task
  // straight past 'Blocked' to 'Complete' while its prerequisites were
  // still unresolved. This re-checks the live dependency graph on every
  // status change, regardless of what the cached status column says.
  // A deactivated prerequisite is excluded (AND e.is_active = 1) — it will
  // never legitimately reach Complete, so it must not keep this task
  // blocked forever. See dependencyService.isEntityDone for the same rule
  // applied elsewhere in the dependency graph.
  const depCheck = await pool.request()
    .input('taskId', sql.Int, taskId)
    .input('done',   sql.NVarChar(30), DONE_STATUS)
    .query(`
      SELECT 1 AS x FROM pm_task_deps d
      INNER JOIN pm_tasks e ON e.task_id = d.depends_on_task_id
      WHERE d.task_id = @taskId AND e.status <> @done AND e.is_deleted = 0 AND e.is_active = 1
    `);
  if (depCheck.recordset.length && newStatus !== 'Blocked') {
    const e = new Error('This task has unresolved prerequisite dependencies — complete them first.');
    e.statusCode = 409; throw e;
  }

  if (await isInactive('task', taskId) || await isInactive('activity', activityId)
      || await isInactive('phase', phaseId) || await isInactive('project', projectId)) {
    const e = new Error('This task is inactive — reactivate it before changing status.');
    e.statusCode = 409; throw e;
  }

  let unblockedIds = [];
  await withTransaction(async (req) => {
    await req()
      .input('status', sql.NVarChar(30), newStatus)
      .input('taskId', sql.Int,          taskId)
      .query(`UPDATE pm_tasks SET status=@status WHERE task_id=@taskId`);
    unblockedIds = newStatus === DONE_STATUS ? await resolveUnblocked(req, 'task', taskId) : [];
  });

  await audit.log({ entityType:'task', entityId:taskId, projectId, userId, action:'status_changed', fieldChanged:'status', oldValue:oldStatus, newValue:newStatus });
  broadcastStatusChanged(projectId, { entityType:'task', entityId:taskId, status:newStatus });
  if (unblockedIds.length) broadcastUnblocked(projectId, { entityType:'task', unblockedIds });

  // Broadcast updated progress immediately so all clients refresh without waiting for a full refetch
  const { getProjectProgress: gpp, getActivityProgress: gap, getPhaseProgress: gphp } = require('./progressService');
  const [projectProg, actProg, phaseProg] = await Promise.all([
    gpp(projectId),
    gap(activityId),
    gphp(phaseId),
  ]);
  broadcastProgressUpdated(projectId, {
    projectProgress: projectProg,
    activityId, activityProgress: actProg,
    phaseId,    phaseProgress:    phaseProg,
  });

  // Real status-history tracking — record the transition right when it
  // happens, not just whenever someone next lists Phases/Activities (see
  // auditService.recordStatusIfChanged). Fire-and-forget: this is a
  // logging side effect, not something the caller should wait on.
  (async () => {
    const [activityHasWork, phaseHasWork, activityRow, phaseRow] = await Promise.all([
      getActivityHasActiveWork(activityId),
      getPhaseHasActiveWork(phaseId),
      pool.request().input('id', sql.Int, activityId).query('SELECT status FROM pm_activities WHERE activity_id=@id'),
      pool.request().input('id', sql.Int, phaseId).query('SELECT status FROM pm_phases WHERE phase_id=@id'),
    ]);
    const derivedActivityStatus = deriveStatus(actProg, activityRow.recordset[0]?.status, activityHasWork);
    const derivedPhaseStatus    = deriveStatus(phaseProg, phaseRow.recordset[0]?.status, phaseHasWork);
    await audit.recordStatusIfChanged('activity', activityId, projectId, derivedActivityStatus);
    await audit.recordStatusIfChanged('phase', phaseId, projectId, derivedPhaseStatus);
  })().catch(() => {});

  // Activity/Phase status is now purely computed from child progress — there's
  // no manual "mark Completed" action left to hang resolveUnblocked off of at
  // those levels. So: every time a task completes, check right here whether
  // that just pushed its parent Activity (and in turn Phase) to 100%, and if
  // so run the same unblock check those levels used to only get on a manual
  // status change. Read AFTER the transaction commits, so progress reflects
  // the update above. resolveUnblocked accepts a plain pool-request factory
  // for non-transactional use — no separate transaction needed here.
  if (newStatus === DONE_STATUS) {
    const activityProgress = await getActivityProgress(activityId);
    if (activityProgress >= 100) {
      // Clear any stale Blocked flag on the activity itself
      await pool.request()
        .input('activityId', sql.Int, activityId)
        .query(`UPDATE pm_activities SET status = 'To Do' WHERE activity_id = @activityId AND status = 'Blocked'`);

      const unblockedActivityIds = await resolveUnblocked(() => pool.request(), 'activity', activityId);
      if (unblockedActivityIds.length) broadcastUnblocked(projectId, { entityType:'activity', unblockedIds: unblockedActivityIds });

      const phaseProgress = await getPhaseProgress(phaseId);
      if (phaseProgress >= 100) {
        // Clear any stale Blocked flag on the phase itself
        await pool.request()
          .input('phaseId', sql.Int, phaseId)
          .query(`UPDATE pm_phases SET status = 'To Do' WHERE phase_id = @phaseId AND status = 'Blocked'`);

        const unblockedPhaseIds = await resolveUnblocked(() => pool.request(), 'phase', phaseId);
        if (unblockedPhaseIds.length) broadcastUnblocked(projectId, { entityType:'phase', unblockedIds: unblockedPhaseIds });
      }
    }
  } else if (oldStatus === DONE_STATUS) {
    // The reverse case: this task was Complete and just moved away from it
    // (e.g. back to Ongoing). Re-check any OTHER task that directly depends
    // on this one via pm_task_deps first — it was only ever unblocked on the
    // assumption this task had genuinely finished, so if it hasn't been
    // touched yet (still 'To Do') it needs to go back to Blocked. This is
    // the task-level counterpart to the Activity/Phase-level re-blocking
    // below (which only covers dependents of the parent Activity/Phase, not
    // of this task itself — a plain task->task dependency edge was
    // previously never re-checked on regression).
    const reblockedTaskIds = await reevaluateDependents(() => pool.request(), 'task', taskId);
    for (const id of reblockedTaskIds) broadcastStatusChanged(projectId, { entityType:'task', entityId:id, status:'Blocked' });

    // Same idea one level up: dropping this task out of Complete can also
    // drop its Activity's (and in turn Phase's) progress back below 100%.
    // Anything that depends on that Activity/Phase — and hasn't been
    // touched yet (still 'To Do') — needs to go back to Blocked too. A
    // dependent that already has work done on it (Ongoing/Complete) is left
    // alone — reevaluateDependents/blockIfNeeded only ever flips FROM 'To Do'.
    const activityProgress = await getActivityProgress(activityId);
    if (activityProgress < 100) {
      const reblockedActivityIds = await reevaluateDependents(() => pool.request(), 'activity', activityId);
      for (const id of reblockedActivityIds) broadcastStatusChanged(projectId, { entityType:'activity', entityId:id, status:'Blocked' });

      const phaseProgress = await getPhaseProgress(phaseId);
      if (phaseProgress < 100) {
        const reblockedPhaseIds = await reevaluateDependents(() => pool.request(), 'phase', phaseId);
        for (const id of reblockedPhaseIds) broadcastStatusChanged(projectId, { entityType:'phase', entityId:id, status:'Blocked' });
      }
    }
  }

  return { taskId, status:newStatus, unblockedTaskIds:unblockedIds };
}

// Tasks are never hard-deleted — always deactivated (is_active=0), never
// is_deleted=1. A hard delete used to happen for tasks with zero confirmed
// assignees, but a deleted task's row disappearing entirely meant any other
// task depending on it (pm_task_deps) lost its dependency's row via the
// INNER JOIN in the depCheck/isEntityDone queries — which those queries
// then read as "nothing to resolve," not as "resolved," leaving the
// dependent BLOCKED FOREVER with literally nothing left to point at or
// remove. Deactivating (not deleting) keeps the row around so the
// dependency-graph queries can see it and correctly treat it as done/
// non-blocking (see dependencyService.isEntityDone/blockIfNeeded), and
// lets a Manager reactivate it later if the deletion was a mistake.
async function deleteTask(taskId, projectId, userId) {
  const pool = await getPool();
  await pool.request()
    .input('taskId', sql.Int, taskId)
    .query(`UPDATE pm_tasks SET is_active=0 WHERE task_id=@taskId`);
  await audit.log({ entityType:'task', entityId:taskId, projectId, userId, action:'deactivated' });

  // Unblock anything that was only waiting on THIS task — same mechanism
  // used when a task completes, just triggered by deactivation instead.
  const unblockedIds = await resolveUnblocked(() => pool.request(), 'task', taskId);
  if (unblockedIds.length) broadcastUnblocked(projectId, { entityType:'task', unblockedIds });

  return { action: 'deactivated' };
}

async function reactivateTask(taskId, projectId, userId) {
  const pool = await getPool();

  // Same gap as activityService.reactivateActivity / phaseService.reactivatePhase:
  // the Reactivate button reads as available whenever the Task's CASCADED
  // isActive is false, which also fires when only an ancestor Activity/
  // Phase/Project is inactive and this Task's own row was never touched.
  // Flipping pm_tasks.is_active=1 in that case is a silent no-op — the Task
  // reads inactive again on the very next fetch because the ancestor still
  // is — so tell the user where to actually act instead of letting the
  // click appear to do nothing.
  if (!(await isInactive('task', taskId))) {
    const parentResult = await pool.request()
      .input('taskId', sql.Int, taskId)
      .query(`
        SELECT a.activity_id AS activityId, ph.phase_id AS phaseId
        FROM pm_tasks t
        INNER JOIN pm_activities a  ON a.activity_id = t.activity_id
        INNER JOIN pm_phases     ph ON ph.phase_id   = a.phase_id
        WHERE t.task_id=@taskId
      `);
    const { activityId, phaseId } = parentResult.recordset[0] || {};
    if (await isInactive('activity', activityId)) {
      const e = new Error("This Task is inactive because its Activity is inactive — reactivate the Activity instead.");
      e.statusCode = 409; throw e;
    }
    if (await isInactive('phase', phaseId)) {
      const e = new Error("This Task is inactive because its Phase is inactive — reactivate the Phase instead.");
      e.statusCode = 409; throw e;
    }
    if (await isInactive('project', projectId)) {
      const e = new Error("This Task is inactive because its Project is inactive — reactivate the Project instead.");
      e.statusCode = 409; throw e;
    }
  }

  await pool.request()
    .input('taskId', sql.Int, taskId)
    .query(`UPDATE pm_tasks SET is_active=1 WHERE task_id=@taskId`);
  await audit.log({ entityType:'task', entityId:taskId, projectId, userId, action:'reactivated' });
}

// Permanent removal — only reachable once the Task is already deactivated
// (same two-step convention as the messages module's thread hard-delete).
// This is the first place a Task's is_deleted ever gets set — see the
// comment above deleteTask for why a Task's row was never allowed to
// disappear before: resolveUnblocked's own query requires is_deleted=0 to
// even see a dependency, so anything still depending on this task has to
// be unblocked BEFORE the row goes away, not after. Deactivation already
// ran resolveUnblocked once (in deleteTask); this re-runs it defensively
// right before the flip in case a new dependency was added since then.
async function hardDeleteTask(taskId, projectId, userId) {
  const pool = await getPool();
  const taskResult = await pool.request()
    .input('taskId', sql.Int, taskId)
    .query(`
      SELECT t.is_active AS ownActive, a.is_active AS activityActive,
             ph.is_active AS phaseActive, pr.is_active AS projectActive
      FROM pm_tasks t
      INNER JOIN pm_activities a  ON a.activity_id = t.activity_id
      INNER JOIN pm_phases     ph ON ph.phase_id   = a.phase_id
      INNER JOIN pm_projects   pr ON pr.project_id = ph.project_id
      WHERE t.task_id=@taskId AND t.is_deleted=0
    `);
  const task = taskResult.recordset[0];
  if (!task) { const e = new Error('Task not found'); e.statusCode = 404; throw e; }
  // Mirrors the CASCADED isActive the Task list already shows (see
  // getTasksForActivity's `isActive: !cascadeInactive`) — a Task reading
  // Inactive there because its Activity/Phase/Project is inactive, even
  // though the Task's own row was never explicitly deactivated, satisfies
  // this guard too. Checking only the Task's own column disagreed with
  // what the user was just shown, producing "Deactivate this Task before
  // permanently deleting it" on a task that already visibly reads Inactive.
  const isActive = task.ownActive !== false && task.activityActive !== false &&
    task.phaseActive !== false && task.projectActive !== false;
  if (isActive) {
    const e = new Error('Deactivate this Task before permanently deleting it.');
    e.statusCode = 409; throw e;
  }

  const unblockedIds = await resolveUnblocked(() => pool.request(), 'task', taskId);
  if (unblockedIds.length) broadcastUnblocked(projectId, { entityType:'task', unblockedIds });

  await pool.request()
    .input('taskId', sql.Int, taskId)
    .query(`UPDATE pm_tasks SET is_deleted=1 WHERE task_id=@taskId`);
  await audit.log({ entityType:'task', entityId:taskId, projectId, userId, action:'hard_deleted' });
}

// ── Send a new assignment request (post-creation) ─────────────────────────────

async function sendAssignmentRequest(taskId, targetUserId, projectId, actorUserId) {
  const pool = await getPool();

  // Look up task name (for the notification payload) + activity_id (for
  // the Viewer check below)
  const taskResult = await pool.request()
    .input('taskId', sql.Int, taskId)
    .query(`SELECT name, activity_id AS activityId FROM pm_tasks WHERE task_id=@taskId AND is_deleted=0`);
  if (!taskResult.recordset[0]) { const e = new Error('Task not found'); e.statusCode = 404; throw e; }

  // See createTask's identical check for why — Viewer means read-only, an
  // assignment they accept would leave them unable to actually do anything
  // with it.
  const effective = await getEffectiveActivityRole(targetUserId, taskResult.recordset[0].activityId);
  if (effective.role === 'Viewer') {
    const e = new Error('Cannot assign a task to a Viewer — they have read-only access. Change their role first if they need to work on this.');
    e.statusCode = 400; throw e;
  }

  // Re-opens a previously Declined row back to Pending instead of silently
  // no-opping — see createTask's identical fix above for why (a Manager
  // re-requesting someone who declined must actually produce a new Pending
  // card, not nothing).
  await pool.request()
    .input('taskId',      sql.Int,              taskId)
    .input('assigneeId',  sql.UniqueIdentifier, targetUserId)
    .input('requestedBy', sql.UniqueIdentifier, actorUserId)
    .query(`
      IF NOT EXISTS (SELECT 1 FROM pm_task_assignment_requests WHERE task_id=@taskId AND assignee_id=@assigneeId)
        INSERT INTO pm_task_assignment_requests (task_id, assignee_id, requested_by)
        VALUES (@taskId, @assigneeId, @requestedBy)
      ELSE
        UPDATE pm_task_assignment_requests
        SET status = 'Pending', requested_by = @requestedBy, created_at = sysdatetimeoffset(), responded_at = NULL
        WHERE task_id = @taskId AND assignee_id = @assigneeId AND status = 'Declined'
    `);

  broadcastAssignmentRequest(targetUserId, { taskId, taskName: taskResult.recordset[0].name, projectId });
  await audit.log({ entityType:'task', entityId:taskId, projectId, userId:actorUserId, action:'assignee_requested', newValue:targetUserId });
}

async function removeAssignmentRequest(taskId, targetUserId, projectId, actorUserId) {
  const pool = await getPool();

  const taskResult = await pool.request()
    .input('taskId', sql.Int, taskId)
    .query(`SELECT activity_id AS activityId FROM pm_tasks WHERE task_id=@taskId`);
  const activityId = taskResult.recordset[0]?.activityId;

  await pool.request()
    .input('taskId',     sql.Int,              taskId)
    .input('assigneeId', sql.UniqueIdentifier, targetUserId)
    .query(`DELETE FROM pm_task_assignment_requests WHERE task_id=@taskId AND assignee_id=@assigneeId`);
  // Also remove from confirmed assignees if they had accepted
  await pool.request()
    .input('taskId', sql.Int,              taskId)
    .input('userId', sql.UniqueIdentifier, targetUserId)
    .query(`DELETE FROM pm_task_assignees WHERE task_id=@taskId AND user_id=@userId`);
  await audit.log({ entityType:'task', entityId:taskId, projectId, userId:actorUserId, action:'assignee_removed', oldValue:targetUserId });

  // Fully auto-sync: drop them from the task thread, and from the Activity
  // thread too if this was their last accepted task in that activity.
  if (activityId) await pmChatService.onAssigneeRemoved(taskId, activityId);
}

// ── Dependency management ─────────────────────────────────────────────────────

async function addTaskDep(taskId, dependsOnId, projectId, userId) {
  // Dependencies are same-level only: a task may only depend on another
  // task within its own Activity (mirrors what the UI's dropdown already
  // offers, enforced here so the API can't be used to link across Activities).
  const pool = await getPool();
  const scopeResult = await pool.request()
    .input('taskId',      sql.Int, taskId)
    .input('dependsOnId', sql.Int, dependsOnId)
    .query(`
      SELECT
        (SELECT activity_id FROM pm_tasks WHERE task_id=@taskId)      AS activityId,
        (SELECT activity_id FROM pm_tasks WHERE task_id=@dependsOnId) AS depActivityId
    `);
  const { activityId, depActivityId } = scopeResult.recordset[0] || {};
  if (!depActivityId) { const e = new Error('Dependency task not found'); e.statusCode = 404; throw e; }
  if (activityId !== depActivityId) {
    const e = new Error('Tasks can only depend on other tasks within the same activity'); e.statusCode = 400; throw e;
  }

  await withTransaction(async (req) => {
    await req()
      .input('taskId',      sql.Int, taskId)
      .input('dependsOnId', sql.Int, dependsOnId)
      .query(`
        IF NOT EXISTS (SELECT 1 FROM pm_task_deps WHERE task_id=@taskId AND depends_on_task_id=@dependsOnId)
          INSERT INTO pm_task_deps (task_id, depends_on_task_id) VALUES (@taskId, @dependsOnId)
      `);
    await blockIfNeeded(req, 'task', taskId, dependsOnId);
  });
  await audit.log({ entityType:'task', entityId:taskId, projectId, userId, action:'dependency_added', newValue:dependsOnId });
}

async function removeTaskDep(taskId, dependsOnId, projectId, userId) {
  const pool = await getPool();
  await pool.request()
    .input('taskId',      sql.Int, taskId)
    .input('dependsOnId', sql.Int, dependsOnId)
    .query(`DELETE FROM pm_task_deps WHERE task_id=@taskId AND depends_on_task_id=@dependsOnId`);

  // Re-evaluate: if no remaining unresolved deps, unblock the task
  await withTransaction(async (req) => {
    const unresolved = await req()
      .input('taskId', sql.Int, taskId)
      .input('done',   sql.NVarChar(30), DONE_STATUS)
      .query(`
        SELECT 1 AS x FROM pm_task_deps d
        INNER JOIN pm_tasks e ON e.task_id = d.depends_on_task_id
        WHERE d.task_id = @taskId AND e.status <> @done AND e.is_deleted = 0
      `);
    if (!unresolved.recordset.length) {
      await req()
        .input('taskId', sql.Int, taskId)
        .query(`UPDATE pm_tasks SET status = 'To Do' WHERE task_id = @taskId AND status = 'Blocked'`);
    }
  });

  await audit.log({ entityType:'task', entityId:taskId, projectId, userId, action:'dependency_removed', oldValue:dependsOnId });
}

// ── My Active Tasks — accepted Ongoing tasks with project/activity context ──────

async function getMyActiveTasks(userId) {
  const pool = await getPool();
  const result = await pool.request()
    .input('userId', sql.UniqueIdentifier, userId)
    .query(`
      SELECT
        t.task_id        AS taskId,
        t.name           AS taskName,
        t.description    AS taskDescription,
        t.priority       AS priority,
        t.status         AS status,
        t.due_date       AS dueDate,
        t.estimated_hours AS estimatedHours,
        a.activity_id    AS activityId,
        a.name           AS activityName,
        ph.phase_id      AS phaseId,
        ph.name          AS phaseName,
        pr.project_id    AS projectId,
        pr.name          AS projectName
      FROM pm_task_assignees ta
      INNER JOIN pm_tasks       t   ON t.task_id       = ta.task_id     AND t.is_deleted  = 0
      INNER JOIN pm_activities  a   ON a.activity_id   = t.activity_id  AND a.is_deleted  = 0
      INNER JOIN pm_phases      ph  ON ph.phase_id      = a.phase_id    AND ph.is_deleted = 0
      INNER JOIN pm_projects    pr  ON pr.project_id    = ph.project_id AND pr.is_deleted = 0
      WHERE ta.user_id = @userId
        AND t.status NOT IN ('Complete')
      ORDER BY ta.assigned_at DESC
    `);
  return result.recordset;
}

// ── Overdue/blocked tasks across MY projects — member dashboard ────────────────
// Unlike getMyActiveTasks (only tasks assigned TO me) this shows every
// overdue/blocked task across every project I'm actually involved in
// (member, activity member, or accepted assignee anywhere in it) — same
// "needs attention" framing as the admin dashboard's org-wide version, just
// scoped to what this user can actually see instead of every project.
// Same project-membership UNION as auditService.getMyRecentAudit.

async function getMyProjectsOverdueAndBlockedTasks(userId) {
  const pool = await getPool();
  const fl = await projectFlags.sqlFlags('pr');
  const result = await pool.request()
    .input('userId', sql.UniqueIdentifier, userId)
    .query(`
      SELECT TOP (100)
        t.task_id        AS taskId,
        t.name           AS taskName,
        t.priority       AS priority,
        t.status         AS status,
        t.due_date       AS dueDate,
        a.activity_id    AS activityId,
        a.name           AS activityName,
        ph.phase_id      AS phaseId,
        ph.name          AS phaseName,
        pr.project_id    AS projectId,
        pr.name          AS projectName,
        CAST(CASE WHEN t.due_date < CAST(GETDATE() AS DATE) AND t.status <> 'Complete' AND ${fl.healthy} = 0
             THEN 1 ELSE 0 END AS BIT) AS isOverdue
      FROM pm_tasks t
      INNER JOIN pm_activities a  ON a.activity_id  = t.activity_id  AND a.is_deleted  = 0
      INNER JOIN pm_phases     ph ON ph.phase_id     = a.phase_id    AND ph.is_deleted = 0
      INNER JOIN pm_projects   pr ON pr.project_id   = ph.project_id AND pr.is_deleted = 0
      WHERE t.is_deleted = 0 AND t.is_active = 1
        AND ${fl.hidden} = 0
        AND (
          t.status = 'Blocked'
          OR (t.due_date < CAST(GETDATE() AS DATE) AND t.status <> 'Complete' AND ${fl.healthy} = 0)
        )
        AND pr.project_id IN (
          SELECT pm.project_id FROM pm_members pm WHERE pm.user_id = @userId
          UNION
          SELECT ph2.project_id
          FROM pm_activity_members am
          INNER JOIN pm_activities ac2 ON ac2.activity_id = am.activity_id
          INNER JOIN pm_phases     ph2 ON ph2.phase_id     = ac2.phase_id
          WHERE am.user_id = @userId
          UNION
          SELECT ph3.project_id
          FROM pm_task_assignees ta3
          INNER JOIN pm_tasks      t3  ON t3.task_id      = ta3.task_id
          INNER JOIN pm_activities ac3 ON ac3.activity_id = t3.activity_id
          INNER JOIN pm_phases     ph3 ON ph3.phase_id     = ac3.phase_id
          WHERE ta3.user_id = @userId
        )
      ORDER BY
        CASE WHEN t.status = 'Blocked' THEN 0 ELSE 1 END,
        t.due_date ASC
    `);
  return result.recordset;
}

// ── Org-wide overdue/blocked tasks — admin dashboard ────────────────────────────
// Same join shape as getMyActiveTasks, but with no per-user WHERE scope
// (admins aren't assignees anywhere) and filtered to only the tasks that
// actually need attention: overdue (past due date, not Complete) or
// currently Blocked by an unresolved dependency.

async function getOrgOverdueAndBlockedTasks() {
  const pool = await getPool();
  const fl = await projectFlags.sqlFlags('pr');
  const result = await pool.request()
    .query(`
      SELECT TOP (100)
        t.task_id        AS taskId,
        t.name           AS taskName,
        t.priority       AS priority,
        t.status         AS status,
        t.due_date       AS dueDate,
        a.activity_id    AS activityId,
        a.name           AS activityName,
        ph.phase_id      AS phaseId,
        ph.name          AS phaseName,
        pr.project_id    AS projectId,
        pr.name          AS projectName,
        CAST(CASE WHEN t.due_date < CAST(GETDATE() AS DATE) AND t.status <> 'Complete' AND ${fl.healthy} = 0
             THEN 1 ELSE 0 END AS BIT) AS isOverdue
      FROM pm_tasks t
      INNER JOIN pm_activities a  ON a.activity_id  = t.activity_id  AND a.is_deleted  = 0
      INNER JOIN pm_phases     ph ON ph.phase_id     = a.phase_id    AND ph.is_deleted = 0
      INNER JOIN pm_projects   pr ON pr.project_id   = ph.project_id AND pr.is_deleted = 0
      WHERE t.is_deleted = 0 AND t.is_active = 1
        AND ${fl.hidden} = 0
        AND (
          t.status = 'Blocked'
          OR (t.due_date < CAST(GETDATE() AS DATE) AND t.status <> 'Complete' AND ${fl.healthy} = 0)
        )
      ORDER BY
        CASE WHEN t.status = 'Blocked' THEN 0 ELSE 1 END,
        t.due_date ASC
    `);
  return result.recordset;
}

// ── Chat thread lookup (used by taskRoutes GET /:id/chat) ──────────────────────

async function getOrCreateTaskThread(taskId) {
  return pmChatService.ensureTaskThread(taskId);
}

module.exports = {
  getTasksForActivity,
  createTask,
  updateTask,
  updateTaskStatus,
  deleteTask,
  reactivateTask,
  hardDeleteTask,
  sendAssignmentRequest,
  removeAssignmentRequest,
  getMyAssignmentRequests,
  getMyActiveTasks,
  acceptAssignmentRequest,
  declineAssignmentRequest,
  addTaskDep,
  removeTaskDep,
  getOrCreateTaskThread,
  getOrgOverdueAndBlockedTasks,
  getMyProjectsOverdueAndBlockedTasks,
  getTaskStatusHistory,
};

// ── Status history — Timeline segmented bars ────────────────────────────────
// Tasks already have real, precise status_changed audit entries (every
// updateTaskStatus call logs one) — no approximation or extra tracking
// needed here, unlike Phase/Activity (see auditService.recordStatusIfChanged).
async function getTaskStatusHistory(taskId) {
  return audit.getStatusHistory('task', taskId);
}