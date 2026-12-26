'use strict';

/**
 * timesheetService — Weekly Internal Team Timesheet module.
 *
 * One row per employee per week in timesheet_weeks (header: free-text
 * employee name + department from dept_master, the week's Mon-Sat range,
 * draft/submitted status, a denormalized total_hours kept in sync on every
 * save so the dashboard can aggregate without re-summing entries), with its
 * day/project/task rows in timesheet_entries (FK to pm_projects — the
 * existing Project Master, never hardcoded).
 *
 * Every submission is still tied to the logged-in account (user_id) even
 * though the display name is free text — that's what "my drafts / my
 * history" and the one-timesheet-per-user-per-week duplicate guard
 * (UQ_timesheet_weeks_user_week) key off of.
 */

const { getPool, withTransaction, sql } = require('../../../config/db');
const { notifySubmission } = require('./timesheetEmail');
const { flagsSupported } = require('../../project-management/services/projectFlagService');

function httpError(status, message) { const e = new Error(message); e.statusCode = status; return e; }

// Quarter-hour (15-minute) granularity, 0.25 .. 10 — a single entry's "Time
// spent" choices, matching the 10h/day cap enforced below.
const VALID_HOURS = Array.from({ length: 40 }, (_, i) => Math.round((i + 1) * 0.25 * 100) / 100);
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MAX_TASK_LEN = 500;
const MAX_REMARKS_LEN = 500;
const MAX_NAME_LEN = 150;

// Leave/Holiday entries are a separate entry_type (never fake rows in
// pm_projects, so they never show up in the real Project Master's reports,
// budgets or hidden-projects list) — hours are fixed server-side from
// leave_type, never trusted from the client.
const LEAVE_TYPES = ['full_day', 'half_day', 'holiday'];
const LEAVE_HOURS = { full_day: 8, half_day: 4, holiday: 8 };
const LEAVE_LABELS = { full_day: 'Full Day Leave', half_day: 'Half Day Leave', holiday: 'Holiday' };

// Default "what did you work on" choices — a plain dropdown (no master
// table yet); the client always offers an "Other (not listed)" option that
// falls back to free text, so this list is never a hard limit.
const STANDARD_ACTIVITIES = [
  'Client Meeting',
  'Internal Meeting',
  'Development',
  'Testing',
  'Research',
  'Support',
  'Planning & Scheduling',
  'Skill Development',
  'Documentation',
  'Field Visit / Travel',
];

function pad(n) { return String(n).padStart(2, '0'); }
function toIsoDate(d) { return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; }

// Parses a plain 'YYYY-MM-DD' string into a UTC-midnight Date — avoids the
// local-timezone shift `new Date('YYYY-MM-DD')` can otherwise cause when a
// JS Date is later formatted back with local getters.
function parseIsoDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return d;
}

// Snaps any date onto the Monday that starts its week (Mon=1..Sun=0/7), so
// the frontend can send whichever date the user picked and this is always
// the canonical week key — matches the week picker's own snapping logic.
function mondayOf(date) {
  const day = date.getUTCDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  return new Date(date.getTime() + diff * 86400000);
}

function weekBounds(weekStartIso) {
  const start = parseIsoDate(weekStartIso);
  if (!start) throw httpError(400, 'weekStartDate must be a valid date (YYYY-MM-DD).');
  const monday = mondayOf(start);
  const saturday = new Date(monday.getTime() + 5 * 86400000);
  return { weekStartDate: toIsoDate(monday), weekEndDate: toIsoDate(saturday), mondayUtc: monday };
}

// A valid "time spent" value: > 0, <= 24, and a multiple of 0.25 (15
// minutes) — matches the CK_timesheet_entries_hours_v2 DB constraint.
function isQuarterHour(h) {
  return Number.isFinite(h) && h > 0 && h <= 24 && Math.abs(h * 4 - Math.round(h * 4)) < 1e-9;
}
function round2(n) { return Math.round(n * 100) / 100; }

// `enforceDailyTotal` is only true on an actual submit (app or public) —
// a draft can be saved half-finished. When true, every one of the week's
// 6 days (Mon-Sat) must total AT LEAST 8 hours and AT MOST 10 hours,
// work + leave combined. Leave/holiday entries are what let a day with
// no real project work still reach 8 so the week can be submitted.
function validateEntries(entries, mondayUtc, { enforceDailyTotal = false } = {}) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw httpError(400, 'At least one timesheet entry is required.');
  }
  if (entries.length > 200) throw httpError(400, 'Too many entries in one week.');

  const weekEndExclusive = mondayUtc.getTime() + 6 * 86400000; // Mon..Sat inclusive
  const mapped = entries.map((raw, idx) => {
    const n = idx + 1;
    const date = parseIsoDate(raw?.date);
    if (!date) throw httpError(400, `Entry ${n}: a valid date is required.`);
    if (date.getTime() < mondayUtc.getTime() || date.getTime() >= weekEndExclusive) {
      throw httpError(400, `Entry ${n}: date must fall within the selected Mon-Sat week.`);
    }
    const remarks = raw?.remarks != null ? String(raw.remarks).trim().slice(0, MAX_REMARKS_LEN) : null;

    if (raw?.entryType === 'leave') {
      const leaveType = String(raw?.leaveType ?? '').trim();
      if (!LEAVE_TYPES.includes(leaveType)) throw httpError(400, `Entry ${n}: a valid leave type is required.`);
      const taskDescription = String(raw?.taskDescription ?? '').trim().slice(0, MAX_TASK_LEN) || LEAVE_LABELS[leaveType];
      return { date: toIsoDate(date), entryType: 'leave', leaveType, projectId: null, taskDescription, hours: LEAVE_HOURS[leaveType], remarks: remarks || null };
    }

    const projectId = parseInt(raw?.projectId, 10);
    if (!Number.isInteger(projectId) || projectId <= 0) throw httpError(400, `Entry ${n}: a project is required.`);
    const taskDescription = String(raw?.taskDescription ?? '').trim();
    if (!taskDescription) throw httpError(400, `Entry ${n}: a task/activity description is required.`);
    if (taskDescription.length > MAX_TASK_LEN) throw httpError(400, `Entry ${n}: task description is too long.`);
    const hours = round2(parseFloat(raw?.hours));
    if (!isQuarterHour(hours)) throw httpError(400, `Entry ${n}: time spent must be in 15-minute steps (e.g. 0.25, 1.5, 8).`);
    return { date: toIsoDate(date), entryType: 'work', leaveType: null, projectId, taskDescription, hours, remarks: remarks || null };
  });

  if (enforceDailyTotal) {
    const byDate = new Map();
    for (const e of mapped) byDate.set(e.date, round2((byDate.get(e.date) || 0) + e.hours));
    const problems = [];
    for (let i = 0; i < 6; i++) {
      const d = new Date(mondayUtc.getTime() + i * 86400000);
      const iso = toIsoDate(d);
      const total = byDate.get(iso) || 0;
      if (total < 8) problems.push(`${DAY_NAMES[d.getUTCDay()]} ${iso.slice(8)}/${iso.slice(5, 7)} (${total}h, need at least 8h)`);
      else if (total > 10) problems.push(`${DAY_NAMES[d.getUTCDay()]} ${iso.slice(8)}/${iso.slice(5, 7)} (${total}h, max 10h)`);
    }
    if (problems.length) throw httpError(400, `Every day must total between 8 and 10 hours before submitting — ${problems.join('; ')}.`);
  }

  return mapped;
}

// ── Form metadata — Department & Project dropdowns, sourced live from the
// existing masters so a newly added department/project appears automatically. ──
async function getFormMeta() {
  const pool = await getPool();
  // Superadmin-hidden projects (migrate_pm_project_flags.sql) are left out of
  // every list/dashboard app-wide — same here. Before that migration has run
  // on a given database, is_hidden doesn't exist yet, so this degrades to
  // "nothing is hidden" rather than erroring.
  const hiddenClause = (await flagsSupported()) ? 'AND is_hidden = 0' : '';
  const [depts, projects, names] = await Promise.all([
    pool.request().query(`SELECT dept_id AS deptId, dept_name AS deptName FROM dept_master WHERE is_active = 1 ORDER BY dept_name`),
    pool.request().query(`SELECT project_id AS projectId, name AS projectName FROM pm_projects WHERE is_deleted = 0 ${hiddenClause} ORDER BY name`),
    // Distinct names already used — fuels an autocomplete suggestion list so
    // nobody has to retype the same name every week; still a free-text
    // field, never a locked dropdown (an employee who's never submitted
    // before shouldn't be blocked from typing their own name).
    pool.request().query(`SELECT DISTINCT employee_name AS employeeName FROM timesheet_weeks ORDER BY employee_name`),
  ]);
  return {
    departments: depts.recordset, projects: projects.recordset, hourOptions: VALID_HOURS,
    standardActivities: STANDARD_ACTIVITIES,
    leaveTypes: LEAVE_TYPES.map(value => ({ value, label: LEAVE_LABELS[value], hours: LEAVE_HOURS[value] })),
    employeeNames: names.recordset.map(r => r.employeeName),
  };
}

async function getWeekRow(userId, weekStartDate) {
  const pool = await getPool();
  const r = await pool.request()
    .input('userId', sql.UniqueIdentifier, userId)
    .input('weekStartDate', sql.Date, weekStartDate)
    .query(`SELECT * FROM timesheet_weeks WHERE user_id = @userId AND week_start_date = @weekStartDate`);
  return r.recordset[0] || null;
}

async function getEntriesFor(timesheetId) {
  const pool = await getPool();
  const r = await pool.request().input('timesheetId', sql.Int, timesheetId).query(`
    SELECT e.entry_id AS entryId, e.entry_date AS entryDate, e.project_id AS projectId,
           p.name AS projectName, e.task_description AS taskDescription, e.hours, e.remarks,
           e.entry_type AS entryType, e.leave_type AS leaveType
    FROM timesheet_entries e
    LEFT JOIN pm_projects p ON p.project_id = e.project_id
    WHERE e.timesheet_id = @timesheetId
    ORDER BY e.entry_date, e.entry_id
  `);
  // A leave/holiday row's project_id is NULL by design (never a fake
  // pm_projects row) — never leave projectName blank in the API response,
  // so nothing downstream (exports, PDFs, ad-hoc reports) shows an empty
  // project string.
  return r.recordset.map(row => ({
    ...row,
    entryDate: toIsoDate(new Date(row.entryDate)),
    projectName: row.projectName || (row.leaveType ? LEAVE_LABELS[row.leaveType] : row.projectName),
  }));
}

function mapHeader(row) {
  return {
    timesheetId: row.timesheet_id,
    employeeName: row.employee_name,
    deptId: row.dept_id,
    weekStartDate: toIsoDate(new Date(row.week_start_date)),
    weekEndDate: toIsoDate(new Date(row.week_end_date)),
    status: row.status,
    totalHours: Number(row.total_hours),
    submittedAt: row.submitted_at,
    createdAt: row.created_at,
    modifiedAt: row.modified_at,
  };
}

// Current user's timesheet (draft or submitted) for the week containing
// `weekStartDate` — or null if they haven't started one yet.
async function getMyWeek(userId, weekStartDate) {
  const { weekStartDate: monday } = weekBounds(weekStartDate);
  const row = await getWeekRow(userId, monday);
  if (!row) return null;
  const entries = await getEntriesFor(row.timesheet_id);
  return { ...mapHeader(row), entries };
}

// Past weeks this user has saved/submitted, newest first — feeds "view
// previously submitted timesheets" / draft resume list.
async function getMyHistory(userId) {
  const pool = await getPool();
  const r = await pool.request().input('userId', sql.UniqueIdentifier, userId).query(`
    SELECT timesheet_id, employee_name, dept_id, week_start_date, week_end_date,
           status, total_hours, submitted_at, created_at, modified_at
    FROM timesheet_weeks
    WHERE user_id = @userId
    ORDER BY week_start_date DESC
  `);
  return r.recordset.map(mapHeader);
}

// Upserts the header + replaces its entries in one transaction. `submit:
// true` marks it submitted (locking it from further edits); the UNIQUE
// (user_id, week_start_date) constraint plus the submitted-status guard
// below are what "prevent accidental duplicate submissions" actually relies
// on — resubmitting an already-submitted week is rejected outright, and
// editing one is rejected too (only a draft can be saved over).
// Shared by both the in-app save (saveWeek, below) and the public,
// no-login form (submitPublicWeek) — everything that doesn't depend on
// whether there's a logged-in account.
async function validateWeekPayload(payload, { enforceDailyTotal = false } = {}) {
  const employeeName = String(payload?.employeeName ?? '').trim();
  if (!employeeName) throw httpError(400, 'Employee name is required.');
  if (employeeName.length > MAX_NAME_LEN) throw httpError(400, 'Employee name is too long.');

  const deptId = parseInt(payload?.deptId, 10);
  if (!Number.isInteger(deptId) || deptId <= 0) throw httpError(400, 'Department is required.');

  const { weekStartDate, weekEndDate, mondayUtc } = weekBounds(payload?.weekStartDate);
  const entries = validateEntries(payload?.entries, mondayUtc, { enforceDailyTotal });

  const pool = await getPool();
  const deptCheck = await pool.request().input('deptId', sql.Int, deptId)
    .query(`SELECT 1 AS ok FROM dept_master WHERE dept_id = @deptId AND is_active = 1`);
  if (!deptCheck.recordset.length) throw httpError(400, 'Selected department was not found.');

  const projectIds = [...new Set(entries.filter(e => e.projectId != null).map(e => e.projectId))];
  if (projectIds.length) {
    const projCheck = await pool.request().query(
      `SELECT project_id FROM pm_projects WHERE is_deleted = 0 AND project_id IN (${projectIds.join(',')})`
    );
    if (projCheck.recordset.length !== projectIds.length) throw httpError(400, 'One or more selected projects were not found.');
  }

  const totalHours = round2(entries.reduce((sum, e) => sum + e.hours, 0));
  return { employeeName, deptId, weekStartDate, weekEndDate, entries, totalHours };
}

async function insertEntries(req, timesheetId, entries) {
  for (const e of entries) {
    await req()
      .input('timesheetId', sql.Int, timesheetId)
      .input('entryDate', sql.Date, e.date)
      .input('projectId', sql.Int, e.projectId)
      .input('taskDescription', sql.NVarChar(MAX_TASK_LEN), e.taskDescription)
      .input('hours', sql.Decimal(5, 2), e.hours)
      .input('remarks', sql.NVarChar(MAX_REMARKS_LEN), e.remarks)
      .input('entryType', sql.VarChar(10), e.entryType)
      .input('leaveType', sql.VarChar(20), e.leaveType)
      .query(`
        INSERT INTO timesheet_entries (timesheet_id, entry_date, project_id, task_description, hours, remarks, entry_type, leave_type)
        VALUES (@timesheetId, @entryDate, @projectId, @taskDescription, @hours, @remarks, @entryType, @leaveType)
      `);
  }
}

async function saveWeek(userId, payload, { submit }) {
  const { employeeName, deptId, weekStartDate, weekEndDate, entries, totalHours } = await validateWeekPayload(payload, { enforceDailyTotal: submit });

  const existing = await getWeekRow(userId, weekStartDate);
  if (existing && existing.status === 'submitted') {
    throw httpError(409, 'This week has already been submitted and can no longer be edited.');
  }

  let timesheetId;
  await withTransaction(async (req) => {
    if (existing) {
      timesheetId = existing.timesheet_id;
      await req()
        .input('id', sql.Int, timesheetId)
        .input('employeeName', sql.NVarChar(MAX_NAME_LEN), employeeName)
        .input('deptId', sql.Int, deptId)
        .input('weekEndDate', sql.Date, weekEndDate)
        .input('status', sql.VarChar(20), submit ? 'submitted' : 'draft')
        .input('totalHours', sql.Decimal(6, 2), totalHours)
        .query(`
          UPDATE timesheet_weeks SET employee_name = @employeeName, dept_id = @deptId,
                 week_end_date = @weekEndDate, status = @status, total_hours = @totalHours,
                 submitted_at = CASE WHEN @status = 'submitted' THEN SYSDATETIMEOFFSET() ELSE submitted_at END,
                 modified_at = SYSDATETIMEOFFSET()
          WHERE timesheet_id = @id
        `);
      await req().input('id', sql.Int, timesheetId).query(`DELETE FROM timesheet_entries WHERE timesheet_id = @id`);
    } else {
      const ins = await req()
        .input('userId', sql.UniqueIdentifier, userId)
        .input('employeeName', sql.NVarChar(MAX_NAME_LEN), employeeName)
        .input('deptId', sql.Int, deptId)
        .input('weekStartDate', sql.Date, weekStartDate)
        .input('weekEndDate', sql.Date, weekEndDate)
        .input('status', sql.VarChar(20), submit ? 'submitted' : 'draft')
        .input('totalHours', sql.Decimal(6, 2), totalHours)
        .query(`
          INSERT INTO timesheet_weeks (user_id, employee_name, dept_id, week_start_date, week_end_date, status, total_hours, submitted_at)
          OUTPUT INSERTED.timesheet_id
          VALUES (@userId, @employeeName, @deptId, @weekStartDate, @weekEndDate, @status, @totalHours,
                  CASE WHEN @status = 'submitted' THEN SYSDATETIMEOFFSET() ELSE NULL END)
        `);
      timesheetId = ins.recordset[0].timesheet_id;
    }

    await insertEntries(req, timesheetId, entries);
  });

  const result = await getMyWeek(userId, weekStartDate);
  if (submit) notifySubmission(result, { source: 'app' }); // not awaited — must never delay/break the submit response
  return result;
}

// Public, no-login submission — same validation as the in-app form, but
// always inserts a brand-new row (user_id = NULL, source = 'public',
// status = 'submitted' immediately: there's no session to save a draft
// against, or to resume one from). See migrate_timesheet_public.sql for why
// user_id is nullable and why this can't de-duplicate the way the in-app
// path does — same tradeoff the public "Share your AI story" form makes.
async function submitPublicWeek(payload) {
  const { employeeName, deptId, weekStartDate, weekEndDate, entries, totalHours } = await validateWeekPayload(payload, { enforceDailyTotal: true });

  let timesheetId;
  await withTransaction(async (req) => {
    const ins = await req()
      .input('employeeName', sql.NVarChar(MAX_NAME_LEN), employeeName)
      .input('deptId', sql.Int, deptId)
      .input('weekStartDate', sql.Date, weekStartDate)
      .input('weekEndDate', sql.Date, weekEndDate)
      .input('totalHours', sql.Decimal(6, 2), totalHours)
      .query(`
        INSERT INTO timesheet_weeks (user_id, employee_name, dept_id, week_start_date, week_end_date, status, total_hours, submitted_at, source)
        OUTPUT INSERTED.timesheet_id
        VALUES (NULL, @employeeName, @deptId, @weekStartDate, @weekEndDate, 'submitted', @totalHours, SYSDATETIMEOFFSET(), 'public')
      `);
    timesheetId = ins.recordset[0].timesheet_id;
    await insertEntries(req, timesheetId, entries);
  });

  const pool = await getPool();
  const r = await pool.request().input('id', sql.Int, timesheetId).query(`SELECT * FROM timesheet_weeks WHERE timesheet_id = @id`);
  const entriesOut = await getEntriesFor(timesheetId);
  const result = { ...mapHeader(r.recordset[0]), entries: entriesOut };
  notifySubmission(result, { source: 'public' }); // not awaited — must never delay/break the submit response
  return result;
}

// ── Leadership dashboard (admin-only) ──────────────────────────────────────
function buildDashboardWhere(req, filters) {
  const clauses = [`w.status = 'submitted'`];
  if (filters.employeeName?.trim()) {
    req.input('employeeName', sql.NVarChar(200), `%${filters.employeeName.trim()}%`);
    clauses.push(`w.employee_name LIKE @employeeName`);
  }
  if (filters.deptId) {
    req.input('deptId', sql.Int, parseInt(filters.deptId, 10));
    clauses.push(`w.dept_id = @deptId`);
  }
  if (filters.weekStart) {
    req.input('rangeStart', sql.Date, filters.weekStart);
    clauses.push(`w.week_start_date >= @rangeStart`);
  }
  if (filters.weekEnd) {
    req.input('rangeEnd', sql.Date, filters.weekEnd);
    clauses.push(`w.week_start_date <= @rangeEnd`);
  }
  return clauses.join(' AND ');
}

// Filter options for the dashboard — distinct employee names actually on
// file, plus the same live Department/Project masters the entry form uses.
async function getDashboardFilters() {
  const pool = await getPool();
  const [meta, names, employeeDepts] = await Promise.all([
    getFormMeta(),
    pool.request().query(`SELECT DISTINCT employee_name AS employeeName FROM timesheet_weeks WHERE status = 'submitted' ORDER BY employee_name`),
    pool.request().query(`SELECT DISTINCT employee_name AS employeeName, dept_id AS deptId FROM timesheet_weeks WHERE status = 'submitted' ORDER BY employee_name`),
  ]);
  return {
    ...meta,
    employeeNames: names.recordset.map(r => r.employeeName),
    // Lets the dashboard scope the Employee picker to whichever Department
    // is currently selected (an employee can span depts across weeks, so
    // this is pairs, not a 1:1 map).
    employeeDepts: employeeDepts.recordset,
  };
}

async function getDashboardSummary(filters = {}) {
  const pool = await getPool();

  const weekReq = pool.request();
  const weekWhere = buildDashboardWhere(weekReq, filters);
  const weeks = await weekReq.query(`
    SELECT w.timesheet_id AS timesheetId, w.employee_name AS employeeName, w.dept_id AS deptId,
           d.dept_name AS deptName, w.week_start_date AS weekStartDate, w.week_end_date AS weekEndDate,
           w.total_hours AS totalHours, w.submitted_at AS submittedAt
    FROM timesheet_weeks w
    INNER JOIN dept_master d ON d.dept_id = w.dept_id
    WHERE ${weekWhere}
    ORDER BY w.week_start_date DESC, w.employee_name
  `);

  const ids = weeks.recordset.map(w => w.timesheetId);
  let entryRows = [];
  if (ids.length) {
    const projectId = filters.projectId ? parseInt(filters.projectId, 10) : null;
    const entryReq = pool.request();
    let entryWhere = `e.timesheet_id IN (${ids.join(',')})`;
    if (projectId) { entryReq.input('projectId', sql.Int, projectId); entryWhere += ` AND e.project_id = @projectId`; }
    // LEFT JOIN — a leave/holiday entry has no project_id (never a fake
    // pm_projects row), and must still show up here as its own "Leave/
    // Holiday" bucket rather than silently vanishing from project-wise
    // analytics (a project filter still excludes it, same as before).
    const entries = await entryReq.query(`
      SELECT e.timesheet_id AS timesheetId, e.project_id AS projectId, ISNULL(p.name, 'Leave/Holiday') AS projectName, e.hours
      FROM timesheet_entries e
      LEFT JOIN pm_projects p ON p.project_id = e.project_id
      WHERE ${entryWhere}
    `);
    entryRows = entries.recordset;
  }

  // When a project filter is applied, a week only "counts" (for the
  // employee/week views below) if it actually has at least one matching
  // entry — recompute per-week hours from the (possibly project-filtered)
  // entry rows rather than trusting the denormalized total.
  const hoursByTimesheet = new Map();
  for (const row of entryRows) {
    hoursByTimesheet.set(row.timesheetId, (hoursByTimesheet.get(row.timesheetId) || 0) + row.hours);
  }
  const relevantWeeks = filters.projectId
    ? weeks.recordset.filter(w => hoursByTimesheet.has(w.timesheetId))
    : weeks.recordset;

  // Employee-wise: total hours, department, weekly contribution.
  const byEmployee = new Map();
  for (const w of relevantWeeks) {
    const key = w.employeeName;
    const hours = filters.projectId ? (hoursByTimesheet.get(w.timesheetId) || 0) : Number(w.totalHours);
    if (!byEmployee.has(key)) byEmployee.set(key, { employeeName: w.employeeName, deptName: w.deptName, totalHours: 0, weeks: [] });
    const entry = byEmployee.get(key);
    entry.totalHours += hours;
    entry.weeks.push({ weekStartDate: w.weekStartDate, weekEndDate: w.weekEndDate, hours });
  }

  // Project-wise: total hours + per-employee contribution.
  const byProject = new Map();
  const weekById = new Map(weeks.recordset.map(w => [w.timesheetId, w]));
  for (const row of entryRows) {
    const w = weekById.get(row.timesheetId);
    if (!w) continue;
    if (!byProject.has(row.projectId)) byProject.set(row.projectId, { projectId: row.projectId, projectName: row.projectName, totalHours: 0, byEmployee: new Map() });
    const p = byProject.get(row.projectId);
    p.totalHours += row.hours;
    p.byEmployee.set(w.employeeName, (p.byEmployee.get(w.employeeName) || 0) + row.hours);
  }

  const employeeSummary = [...byEmployee.values()]
    .map(e => ({ ...e, totalHours: Math.round(e.totalHours * 100) / 100 }))
    .sort((a, b) => b.totalHours - a.totalHours);

  const projectSummary = [...byProject.values()]
    .map(p => ({
      projectId: p.projectId, projectName: p.projectName,
      totalHours: Math.round(p.totalHours * 100) / 100,
      employees: [...p.byEmployee.entries()]
        .map(([employeeName, hours]) => ({ employeeName, hours: Math.round(hours * 100) / 100 }))
        .sort((a, b) => b.hours - a.hours),
    }))
    .sort((a, b) => b.totalHours - a.totalHours);

  return {
    employeeSummary,
    projectSummary,
    totalHours: Math.round(employeeSummary.reduce((s, e) => s + e.totalHours, 0) * 100) / 100,
    weekCount: new Set(relevantWeeks.map(w => w.weekStartDate.toString?.() ?? w.weekStartDate)).size,
    submissions: relevantWeeks.map(w => ({
      timesheetId: w.timesheetId, employeeName: w.employeeName, deptName: w.deptName,
      weekStartDate: w.weekStartDate, weekEndDate: w.weekEndDate,
      totalHours: filters.projectId ? (hoursByTimesheet.get(w.timesheetId) || 0) : Number(w.totalHours),
      submittedAt: w.submittedAt,
    })),
  };
}

module.exports = {
  VALID_HOURS, DAY_NAMES, httpError,
  getFormMeta, getMyWeek, getMyHistory, saveWeek, submitPublicWeek,
  getDashboardFilters, getDashboardSummary,
};
