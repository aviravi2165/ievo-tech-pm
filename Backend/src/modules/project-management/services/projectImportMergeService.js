'use strict';

/**
 * projectImportMergeService — the "update a project that already has content" half of the Excel import.
 *
 * projectImportService reads and checks the file; when the project already has phases it hands the
 * parsed Phase → Activity → Task tree to this file, which
 *   1. matches the file's rows to what is already in the project BY NAME (case-insensitive, inside the
 *      same parent; a repeated task name matches in order),
 *   2. works out what would be added, what would be updated and how weights must be re-balanced,
 *   3. checks all of it (dates, people, weights, blocked parents) and reports problems by row, and
 *   4. on confirmation applies it through the same create/update services the rest of the app uses.
 *
 * Two modes (opts.update):
 *   false  "Add only"    new phases / activities / tasks are added; matching items are left exactly as they are.
 *   true   "Add + update" matching items also take the values filled in the file. A BLANK cell never erases
 *                         anything. Dates that are already set stay locked for non-admins (the app's date-change
 *                         rule) and are reported as warnings instead of being changed.
 *
 * Nothing in the project is ever deleted by an import: items that are not in the file stay untouched.
 *
 * Weights: every group of siblings must total 100, so adding items means the existing siblings give up some
 * share. New items take the weight written in the file, or an equal share when blank; the existing siblings
 * are scaled down in proportion (to their current weights) to make room. The preview lists every change.
 *
 * Failure handling: structure and field changes are applied first; if one fails everything created is removed
 * and every changed value is put back. Owner changes, assignment requests and status changes come last and are
 * best-effort: a problem there is reported as a warning (the rest has already succeeded).
 */

const ExcelJS = require('exceljs');
const { getPool, sql } = require('../../../config/db');
const phaseService = require('./phaseService');
const activityService = require('./activityService');
const taskService = require('./taskService');

// projectImportService requires this file lazily as well, so neither is half-loaded when used.
const imp = () => require('./projectImportService');

const low = (s) => String(s ?? '').trim().toLowerCase();
const r2 = (n) => Math.round(n * 100) / 100;
const isoDate = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const numOrNull = (v) => (v == null ? null : Number(v));
const EPS = 0.004;

// ── What is in the project now ───────────────────────────────────────────────

async function loadExisting(projectId) {
  const pool = await getPool();
  const q = async (text) => (await pool.request().input('p', sql.Int, projectId).query(text)).recordset;
  const phases = await q(`
    SELECT phase_id AS id, name, weightage, planned_start AS plannedStart, planned_end AS plannedEnd, status
    FROM pm_phases WHERE project_id=@p AND is_deleted=0 AND is_active=1 ORDER BY display_order, phase_id`);
  const acts = await q(`
    SELECT a.activity_id AS id, a.phase_id AS phaseId, a.name, a.weightage, a.planned_start AS plannedStart, a.planned_end AS plannedEnd,
           a.owner_id AS ownerId, LOWER(u.email) AS ownerEmail, a.status
    FROM pm_activities a JOIN pm_phases ph ON ph.phase_id = a.phase_id LEFT JOIN auth_users u ON u.user_id = a.owner_id
    WHERE ph.project_id=@p AND ph.is_deleted=0 AND ph.is_active=1 AND a.is_deleted=0 AND a.is_active=1 ORDER BY a.display_order, a.activity_id`);
  const tasks = await q(`
    SELECT t.task_id AS id, t.activity_id AS activityId, t.name, t.description, t.priority, t.status, t.weightage,
           t.start_date AS startDate, t.due_date AS dueDate
    FROM pm_tasks t JOIN pm_activities a ON a.activity_id = t.activity_id JOIN pm_phases ph ON ph.phase_id = a.phase_id
    WHERE ph.project_id=@p AND ph.is_deleted=0 AND ph.is_active=1 AND a.is_deleted=0 AND a.is_active=1 AND t.is_deleted=0 AND t.is_active=1
    ORDER BY t.task_id`);
  const reqs = await q(`
    SELECT r.task_id AS taskId, LOWER(u.email) AS email, r.status
    FROM pm_task_assignment_requests r JOIN auth_users u ON u.user_id = r.assignee_id JOIN pm_tasks t ON t.task_id = r.task_id
    JOIN pm_activities a ON a.activity_id = t.activity_id JOIN pm_phases ph ON ph.phase_id = a.phase_id WHERE ph.project_id=@p`);

  const reqBy = new Map();
  for (const r of reqs) { if (!reqBy.has(r.taskId)) reqBy.set(r.taskId, []); reqBy.get(r.taskId).push({ email: r.email, status: r.status }); }
  return {
    phases: phases.map(p => ({ ...p, weightage: numOrNull(p.weightage), plannedStart: isoDate(p.plannedStart), plannedEnd: isoDate(p.plannedEnd) })),
    acts: acts.map(a => ({ ...a, weightage: numOrNull(a.weightage), plannedStart: isoDate(a.plannedStart), plannedEnd: isoDate(a.plannedEnd) })),
    tasks: tasks.map(t => ({ ...t, weightage: numOrNull(t.weightage), startDate: isoDate(t.startDate), dueDate: isoDate(t.dueDate), requests: reqBy.get(t.id) || [] })),
  };
}

// ── Weights ──────────────────────────────────────────────────────────────────

/**
 * Decides the final weight of every item of ONE group of siblings (existing + new), so the group totals 100.
 * items: [{ isNew, current (number|null), given (number|undefined), row }] — `current` is what an existing item has now,
 *        `given` is what the file says. Returns { finals: Map(item -> weight) | null (nothing to change), problems,
 *        ignoredGiven (the file's weights for existing items were not a complete, consistent set, so they were not applied) }.
 */
function planWeights(items, update, label) {
  const problems = [];
  const news = items.filter(i => i.isNew);
  const olds = items.filter(i => !i.isNew);
  const unspecNew = news.filter(i => i.given === undefined);
  const u = unspecNew.length;

  const fixed = new Map();
  for (const n of news) if (n.given !== undefined) fixed.set(n, n.given);
  // Weights written in the file for EXISTING items are applied only as a complete set: every item of the group has one
  // and, with the new items' own weights, they total 100. Anything less (a stale file, a partial list) is left alone
  // rather than guessed at — the caller reports it as a warning.
  const sumOf = (list) => list.reduce((a, i) => a + (i.given || 0), 0);
  const completeSet = update && u === 0 && olds.length > 0 && olds.every(o => o.given !== undefined) && Math.abs(sumOf(olds) + sumOf(news) - 100) <= 0.01;
  const ignoredGiven = update && u === 0 && olds.some(o => o.given !== undefined) && !completeSet;
  if (completeSet) for (const o of olds) fixed.set(o, o.given);

  const existingChanged = completeSet && olds.some(o => o.current == null || Math.abs(o.given - o.current) > EPS);
  if (!news.length && !existingChanged) return { finals: null, problems, ignoredGiven };      // nothing added, nothing re-weighted: leave the group alone

  for (const [it, w] of fixed) if (!(w >= 1 && w <= 100)) problems.push({ row: it.row, message: `${label} weight must be between 1 and 100.` });

  const flexOld = olds.filter(o => !fixed.has(o));
  const fixedSum = r2([...fixed.values()].reduce((a, b) => a + b, 0));
  const left = r2(100 - fixedSum);
  const flexCount = flexOld.length + u;
  const finals = new Map(fixed);

  if (flexCount === 0) {
    if (Math.abs(left) > 0.01) problems.push({ row: (items.find(i => fixed.has(i)) || items[0]).row, message: `The ${label.toLowerCase()} weights in this group add up to ${fixedSum}, not 100.` });
    return { finals, problems, ignoredGiven };
  }
  if (left < flexCount - 1e-9) {
    problems.push({ row: (news[0] || flexOld[0]).row, message: `The ${label.toLowerCase()} weights written in this group leave only ${Math.max(0, left)}% for the other ${flexCount} item${flexCount === 1 ? '' : 's'} — each needs at least 1%. Lower some weights or add fewer items.` });
    return { finals: null, problems, ignoredGiven };
  }

  const newShare = u > 0 ? left / flexCount : 0;
  const rest = left - u * newShare;
  // Existing siblings are scaled in proportion to what they have (or what the file says, when it says).
  const base = (o) => (update && o.given !== undefined && u > 0 ? o.given : o.current);
  const baseVals = flexOld.map(base);
  const baseSum = baseVals.reduce((a, b) => a + (b || 0), 0);
  const equalSplit = flexOld.length > 0 && (baseVals.some(v => !(v > 0)) || baseSum <= 0);
  const raw = new Map();
  flexOld.forEach((o, i) => raw.set(o, equalSplit ? rest / flexOld.length : (rest * baseVals[i]) / baseSum));
  unspecNew.forEach(n => raw.set(n, newShare));

  // Round to hundredths without losing or gaining anything: the biggest remainders take the spare hundredths.
  const entries = [...raw.entries()].map(([it, v]) => { const h = v * 100; const fl = Math.floor(h + 1e-9); return { it, fl, fr: h - fl }; });
  let spare = Math.round(left * 100) - entries.reduce((a, e) => a + e.fl, 0);
  [...entries].sort((a, b) => b.fr - a.fr).slice(0, Math.max(0, spare)).forEach(e => { e.fl += 1; });
  for (const e of entries) {
    finals.set(e.it, e.fl / 100);
    if (e.fl / 100 < 1) problems.push({ row: e.it.row, message: `Fitting the new ${label.toLowerCase()}s into this group would leave one at less than 1%. Give the new ones explicit weights, or add fewer.` });
  }
  return { finals, problems, ignoredGiven };
}

// ── Matching and planning ────────────────────────────────────────────────────

const normPriority = (raw) => { if (!raw) return undefined; return imp().PRIORITIES.find(x => x.toLowerCase() === raw.toLowerCase()) || null; };
const normStatus = (raw) => { if (!raw) return undefined; return imp().STATUS_ALIASES[raw.toLowerCase()] || null; };
const existingStatusOf = (s) => (s === 'Blocked' ? 'To Do' : (imp().STATUS_ALIASES[low(s)] || s));

function takeFirst(list, name, used) {
  const n = low(name);
  const hit = list.find(x => !used.has(x.id) && low(x.name) === n);
  if (hit) used.add(hit.id);
  return hit || null;
}

/** Turns the parsed file + the current project into a plan: nodes with their changes, weights, problems and warnings. */
async function analyseMerge(projectId, parsed, opts) {
  const { INTERNALS } = imp();
  const { lookupUsers, EMAIL_RE } = INTERNALS;
  const { phases: tree, problems, proj } = parsed;
  const update = !!opts.update;
  const isAdmin = !!opts.isAdmin;
  const warnings = [];
  const ex = await loadExisting(projectId);
  const projectStart = proj.plannedStart ? isoDate(proj.plannedStart) : null;

  const node = (level, src, e, parent) => ({ level, src, ex: e, isNew: !e, orphan: !src, parent, name: src ? src.name : e.name, row: src ? src.row : 0,
    fields: {}, changed: [], later: {}, weightFinal: undefined, weightChange: null, children: [], id: e ? e.id : null });
  const planDate = (n, field, label, column, given, current) => {
    if (!update || given === undefined || given === current) return;
    if (current && !isAdmin) {
      warnings.push({ row: n.row, column, message: `${label} of "${n.name}" is already set (${current}) and locked — to change it to ${given}, send a date-change request in Specula. Skipped.` });
      return;
    }
    n.fields[field] = given; n.changed.push(label);
  };

  // 1. match every file row to an existing item, or mark it new
  const phaseNodes = [];
  const usedPh = new Set();
  for (const p of tree) {
    const e = takeFirst(ex.phases, p.name, usedPh);
    const pn = node('phase', p, e, null);
    if (pn.isNew) { pn.fields = { plannedStart: p.start || null, plannedEnd: p.end || null }; }
    else { planDate(pn, 'plannedStart', 'Start date', 'Phase Start', p.start, e.plannedStart); planDate(pn, 'plannedEnd', 'End date', 'Phase End', p.end, e.plannedEnd); }
    pn.effStart = pn.isNew ? (p.start || null) : (pn.fields.plannedStart ?? e.plannedStart);
    pn.effEnd = pn.isNew ? (p.end || null) : (pn.fields.plannedEnd ?? e.plannedEnd);
    phaseNodes.push(pn);

    const exActs = e ? ex.acts.filter(a => a.phaseId === e.id) : [];
    const usedAct = new Set();
    for (const a of p.activities) {
      const ea = takeFirst(exActs, a.name, usedAct);
      const an = node('activity', a, ea, pn);
      if (an.isNew) an.fields = { plannedStart: a.start || null, plannedEnd: a.end || null, ownerEmail: a.ownerEmail || null };
      else {
        planDate(an, 'plannedStart', 'Start date', 'Activity Start', a.start, ea.plannedStart);
        planDate(an, 'plannedEnd', 'End date', 'Activity End', a.end, ea.plannedEnd);
        if (update && a.ownerEmail && a.ownerEmail !== (ea.ownerEmail || '')) { an.later.ownerEmail = a.ownerEmail; an.changed.push('Owner'); }
      }
      an.effStart = an.isNew ? (a.start || null) : (an.fields.plannedStart ?? ea.plannedStart);
      an.effEnd = an.isNew ? (a.end || null) : (an.fields.plannedEnd ?? ea.plannedEnd);
      pn.children.push(an);

      const exTasks = ea ? ex.tasks.filter(t => t.activityId === ea.id) : [];
      const usedTask = new Set();
      for (const t of a.tasks) {
        const et = takeFirst(exTasks, t.name, usedTask);
        const tn = node('task', t, et, an);
        const prio = normPriority(t.priority), stat = normStatus(t.status);
        if (prio === null) problems.push({ row: t.row, column: 'Priority', message: `"${t.priority}" is not a priority. Use Low, Medium, High or Critical.` });
        if (stat === null) problems.push({ row: t.row, column: 'Task Status', message: `"${t.status}" is not a status. Use To Do, Ongoing or Complete.` });
        if (tn.isNew) {
          tn.fields = { description: t.description || null, priority: prio || 'Medium', startDate: t.start || null, dueDate: t.due || null };
          tn.later.status = stat && stat !== 'To Do' ? stat : undefined;
          tn.later.assignees = t.assignees;
        } else if (update) {
          planDate(tn, 'startDate', 'Start date', 'Task Start', t.start, et.startDate);
          planDate(tn, 'dueDate', 'Due date', 'Task Due Date', t.due, et.dueDate);
          if (prio && prio !== et.priority) { tn.fields.priority = prio; tn.changed.push('Priority'); }
          if (t.description && t.description.trim() !== (et.description || '').trim()) { tn.fields.description = t.description; tn.changed.push('Description'); }
          if (stat && stat !== existingStatusOf(et.status)) { tn.later.status = stat; tn.changed.push('Status'); }
          const have = new Set(et.requests.filter(r => r.status !== 'Declined').map(r => r.email));
          const add = [...new Set(t.assignees)].filter(e => !have.has(e));
          if (add.length) { tn.later.assignees = add; tn.changed.push('Assignees'); }
        }
        tn.effStart = tn.isNew ? (t.start || null) : (tn.fields.startDate ?? et.startDate);
        tn.effDue = tn.isNew ? (t.due || null) : (tn.fields.dueDate ?? et.dueDate);
        an.children.push(tn);
      }
    }
  }
  // items that are in the project but not in the file stay as they are (they only take part in the weight arithmetic)
  const addOrphans = (list, parentNode, level, into) => { for (const e of list) if (!into.some(n => n.ex === e)) into.push(node(level, null, e, parentNode)); };
  addOrphans(ex.phases, null, 'phase', phaseNodes);
  for (const pn of phaseNodes) {
    if (!pn.ex) continue;
    addOrphans(ex.acts.filter(a => a.phaseId === pn.ex.id), pn, 'activity', pn.children);
    for (const an of pn.children) if (an.ex) addOrphans(ex.tasks.filter(t => t.activityId === an.ex.id), an, 'task', an.children);
  }

  // 2. a phase that is new needs an activity; an existing one named only to change its dates does not
  for (const pn of phaseNodes) if (pn.src && pn.isNew && !pn.src.activities.length) problems.push({ row: pn.row, column: 'Activity *', message: `New phase "${pn.name}" has no activity.` });

  // 3. weights, group by group
  const weightGroup = (nodes, label) => {
    const items = nodes.map(n => ({ n, isNew: n.isNew, current: n.ex ? n.ex.weightage : null, given: n.src ? n.src.weight : undefined, row: n.row || (nodes.find(x => x.row) || {}).row || 2 }));
    const res = planWeights(items, update, label);
    for (const pr of res.problems) problems.push({ row: pr.row, column: `${label} Weight %`, message: pr.message });
    if (res.ignoredGiven) {
      const at = nodes.find(x => x.src && x.src.weight !== undefined && !x.isNew);
      warnings.push({ row: at ? at.row : 2, column: `${label} Weight %`, message: `The ${label.toLowerCase()} weights written for the existing items of this group were not used: weights are applied only when the file gives every item of the group a weight and they total 100. The current weights were kept.` });
    }
    if (!res.finals) return;
    for (const it of items) {
      const f = res.finals.get(it);
      if (f === undefined) continue;
      it.n.weightFinal = f;
      if (it.n.ex && (it.n.ex.weightage == null || Math.abs(f - it.n.ex.weightage) > EPS)) {
        it.n.weightChange = { before: it.n.ex.weightage, after: f };   // listed on its own in the preview, not counted as an "update"
      }
    }
  };
  weightGroup(phaseNodes, 'Phase');
  for (const pn of phaseNodes) {
    if (pn.orphan) continue;
    weightGroup(pn.children, 'Activity');
    for (const an of pn.children) if (!an.orphan) weightGroup(an.children, 'Task');
  }

  // 4. dates and blocked parents, using the dates the item will have once the import is applied
  const dateOkay = (n) => n.isNew || n.fields.plannedStart !== undefined || n.fields.plannedEnd !== undefined || n.fields.startDate !== undefined || n.fields.dueDate !== undefined;
  for (const pn of phaseNodes) {
    if (!pn.src) continue;
    if (dateOkay(pn)) {
      if (pn.effStart && pn.effEnd && pn.effEnd < pn.effStart) problems.push({ row: pn.row, column: 'Phase End', message: `Phase "${pn.name}" ends before it starts.` });
      if (pn.effStart && projectStart && pn.effStart < projectStart && (pn.isNew || pn.fields.plannedStart !== undefined)) problems.push({ row: pn.row, column: 'Phase Start', message: `Phase "${pn.name}" starts before the project's start date (${projectStart}).` });
    }
    for (const an of pn.children) {
      if (!an.src) continue;
      if (an.isNew && pn.ex && pn.ex.status === 'Blocked') problems.push({ row: an.row, column: 'Activity *', message: `Phase "${pn.name}" is blocked by an unresolved dependency — new activities cannot be added to it yet.` });
      if (dateOkay(an)) {
        if (an.effStart && an.effEnd && an.effEnd < an.effStart) problems.push({ row: an.row, column: 'Activity End', message: `Activity "${an.name}" ends before it starts.` });
        if (an.effStart && pn.effStart && an.effStart < pn.effStart && (an.isNew || an.fields.plannedStart !== undefined)) problems.push({ row: an.row, column: 'Activity Start', message: `Activity "${an.name}" starts before its phase "${pn.name}" (${pn.effStart}).` });
      }
      for (const tn of an.children) {
        if (!tn.src) continue;
        if (tn.isNew && ((an.ex && an.ex.status === 'Blocked') || (pn.ex && pn.ex.status === 'Blocked'))) problems.push({ row: tn.row, column: 'Task', message: `Activity "${an.name}" is blocked by an unresolved dependency — new tasks cannot be added to it yet.` });
        if (dateOkay(tn)) {
          if (tn.effStart && tn.effDue && tn.effDue < tn.effStart) problems.push({ row: tn.row, column: 'Task Due Date', message: `Task "${tn.name}" is due before it starts.` });
          if (tn.effStart && an.effStart && tn.effStart < an.effStart && (tn.isNew || tn.fields.startDate !== undefined)) problems.push({ row: tn.row, column: 'Task Start', message: `Task "${tn.name}" starts before its activity "${an.name}" (${an.effStart}).` });
        }
      }
    }
  }

  // 5. people, by email
  const emailRows = [];
  const acts = phaseNodes.flatMap(p => p.children).filter(n => n.src);
  const tasks = acts.flatMap(a => a.children).filter(n => n.src);
  for (const a of acts) {
    const em = a.isNew ? a.fields.ownerEmail : a.later.ownerEmail;
    if (em) emailRows.push({ email: em, row: a.src.ownerRow || a.row, column: 'Activity Owner Email' });
  }
  for (const t of tasks) for (const e of new Set(t.later.assignees || [])) emailRows.push({ email: e, row: t.row, column: 'Task Assignee Emails' });
  const users = await lookupUsers(emailRows.map(x => x.email).filter(e => EMAIL_RE.test(e)));
  const idOf = new Map();
  for (const { email, row, column } of emailRows) {
    if (!EMAIL_RE.test(email)) { problems.push({ row, column, message: `"${email}" is not a valid email address.` }); continue; }
    const u = users.get(email);
    if (!u) { problems.push({ row, column, message: `No Specula user has the email ${email}.` }); continue; }
    if (u.isActive === false) { problems.push({ row, column, message: `${email} is an inactive user.` }); continue; }
    idOf.set(email, u.userId);
  }
  for (const a of acts) {
    if (a.isNew) a.fields.ownerId = a.fields.ownerEmail ? (idOf.get(a.fields.ownerEmail) || null) : null;
    else if (a.later.ownerEmail) a.later.ownerId = idOf.get(a.later.ownerEmail) || null;
  }
  for (const t of tasks) t.later.assigneeIds = [...new Set(t.later.assignees || [])].map(e => idOf.get(e)).filter(Boolean);

  problems.sort((x, y) => x.row - y.row);
  warnings.sort((x, y) => x.row - y.row);
  return { mode: 'merge', update, isAdmin, ex, phaseNodes, problems, warnings, counts: parsed.counts };
}

// ── Preview ──────────────────────────────────────────────────────────────────

function flatten(plan) {
  const phases = plan.phaseNodes;
  const acts = phases.flatMap(p => p.children);
  const tasks = acts.flatMap(a => a.children);
  return { phases, acts, tasks };
}
const isChanged = (n) => !n.isNew && !n.orphan && (n.changed.length > 0);

function previewMerge(plan) {
  const { phases, acts, tasks } = flatten(plan);
  const tally = (list) => ({ add: list.filter(n => n.src && n.isNew).length, matched: list.filter(n => n.src && !n.isNew && !isChanged(n)).length, update: list.filter(isChanged).length });
  const tp = tally(phases), ta = tally(acts), tt = tally(tasks);
  const matchedPhases = phases.filter(n => n.src && !n.isNew).length, matchedActs = acts.filter(n => n.src && !n.isNew).length, matchedTasks = tasks.filter(n => n.src && !n.isNew).length;
  const weightChanges = [...phases, ...acts, ...tasks].filter(n => n.weightChange).map(n => ({
    level: n.level, parent: n.parent ? n.parent.name : null, name: n.name, before: n.weightChange.before, after: n.weightChange.after, inFile: !!n.src }));
  const changes = [...phases, ...acts, ...tasks].filter(isChanged).map(n => ({ level: n.level, parent: n.parent ? n.parent.name : null, name: n.name, fields: n.changed }));
  const state = (n) => (n.isNew ? 'new' : isChanged(n) ? 'update' : 'same');
  const outline = plan.problems.length ? [] : phases.filter(p => p.src).map(p => ({
    name: p.name, state: state(p), weightage: p.weightFinal ?? p.ex?.weightage ?? null, start: p.effStart || null, end: p.effEnd || null,
    activities: p.children.filter(a => a.src).map(a => ({ name: a.name, state: state(a), weightage: a.weightFinal ?? a.ex?.weightage ?? null,
      tasks: a.children.filter(t => t.src).length, newTasks: a.children.filter(t => t.src && t.isNew).length, updatedTasks: a.children.filter(isChanged).length, owner: a.src.ownerEmail || null })),
  }));
  return {
    ok: plan.problems.length === 0,
    mode: 'merge',
    update: plan.update,
    counts: plan.counts,
    problems: plan.problems.slice(0, 100),
    moreProblems: Math.max(0, plan.problems.length - 100),
    merge: {
      add: { phases: tp.add, activities: ta.add, tasks: tt.add },
      updated: { phases: tp.update, activities: ta.update, tasks: tt.update },
      matched: { phases: matchedPhases, activities: matchedActs, tasks: matchedTasks },
      untouched: { phases: plan.ex.phases.length - matchedPhases, activities: plan.ex.acts.length - matchedActs, tasks: plan.ex.tasks.length - matchedTasks },
      weightChanges: weightChanges.slice(0, 100), moreWeightChanges: Math.max(0, weightChanges.length - 100),
      changes: changes.slice(0, 100), moreChanges: Math.max(0, changes.length - 100),
      warnings: plan.warnings.slice(0, 100), moreWarnings: Math.max(0, plan.warnings.length - 100),
      nothingToDo: !tp.add && !ta.add && !tt.add && !weightChanges.length && !changes.length,
    },
    outline,
  };
}

// ── Apply ────────────────────────────────────────────────────────────────────

const RESTORE_TYPES = { weightage: sql.Decimal(5, 2), planned_start: sql.Date, planned_end: sql.Date, start_date: sql.Date, due_date: sql.Date, priority: sql.NVarChar(20), description: sql.NVarChar(sql.MAX) };
const RESTORE_COLS = {
  pm_phases:     (e) => ({ weightage: e.weightage, planned_start: e.plannedStart, planned_end: e.plannedEnd }),
  pm_activities: (e) => ({ weightage: e.weightage, planned_start: e.plannedStart, planned_end: e.plannedEnd }),
  pm_tasks:      (e) => ({ weightage: e.weightage, start_date: e.startDate, due_date: e.dueDate, priority: e.priority, description: e.description }),
};

async function undo(created, snaps) {
  const pool = await getPool();
  const list = (a) => a.map(Number).join(',');
  // the chat threads made for the new activities/tasks hide with them (soft delete, like the rest of the app)
  const convs = [];
  if (created.acts.length) convs.push(...(await pool.request().query(`SELECT conversation_id AS id FROM pm_activity_threads WHERE activity_id IN (${list(created.acts)})`)).recordset.map(r => r.id));
  if (created.tasks.length) convs.push(...(await pool.request().query(`SELECT conversation_id AS id FROM pm_task_threads WHERE task_id IN (${list(created.tasks)})`)).recordset.map(r => r.id));
  if (created.tasks.length) await pool.request().query(`DELETE FROM pm_tasks WHERE task_id IN (${list(created.tasks)})`);
  if (created.acts.length) await pool.request().query(`DELETE FROM pm_activities WHERE activity_id IN (${list(created.acts)})`);
  if (created.phases.length) await pool.request().query(`DELETE FROM pm_phases WHERE phase_id IN (${list(created.phases)})`);
  const ids = convs.filter(Boolean);
  if (ids.length) await pool.request().query(`UPDATE comm_conversations SET is_deleted = 1 WHERE conversation_id IN (${ids.map(c => `'${c}'`).join(',')})`);
  for (const s of [...snaps].reverse()) {
    const keys = Object.keys(s.vals);
    const req = pool.request().input('id', sql.Int, s.id);
    keys.forEach((k, i) => req.input(`v${i}`, RESTORE_TYPES[k], s.vals[k]));
    await req.query(`UPDATE ${s.table} SET ${keys.map((k, i) => `${k}=@v${i}`).join(', ')} WHERE ${s.idCol}=@id`);
  }
}

async function runMerge(projectId, userId, plan) {
  const isAdmin = plan.isAdmin;
  const created = { phases: [], acts: [], tasks: [] };
  const snaps = [];
  const added = { phases: 0, activities: 0, tasks: 0 };
  const newTaskNodes = [];
  const bodyOf = (n) => ({ ...n.fields, ...(n.weightChange ? { weightage: n.weightChange.after } : {}) });
  const snap = (table, idCol, e) => snaps.push({ table, idCol, id: e.id, vals: RESTORE_COLS[table](e) });

  // Within a group the weights must never add up to more than 100 at any moment, because the services check that on
  // every write: so existing items that give weight up go first, then the new ones are created, then any that take more.
  const doGroup = async (nodes, ops) => {
    const lower = [], raise = [], news = [];
    for (const n of nodes) {
      if (n.isNew) { if (n.src) news.push(n); continue; }
      // Items that are not in the file are never edited, except that they give up (or take) weight to keep the group at 100.
      if (!Object.keys(n.fields).length && !n.weightChange) continue;
      (n.weightChange && n.weightChange.after > (n.ex.weightage ?? 0) + EPS ? raise : lower).push(n);
    }
    for (const n of lower) await ops.update(n);
    for (const n of news) await ops.create(n);
    for (const n of raise) await ops.update(n);
    for (const n of nodes) if (n.src && ops.children) await ops.children(n);
  };
  const taskOps = (an) => ({
    update: async (n) => { snap('pm_tasks', 'task_id', n.ex); await taskService.updateTask(n.ex.id, projectId, userId, bodyOf(n), isAdmin); },
    create: async (n) => {
      const t = await taskService.createTask(an.id, projectId, userId, {
        name: n.name, description: n.fields.description, priority: n.fields.priority, startDate: n.fields.startDate, dueDate: n.fields.dueDate,
        weightage: n.weightFinal, assigneeIds: n.later.assigneeIds || [],
      });
      created.tasks.push(t.taskId); n.id = t.taskId; added.tasks++; newTaskNodes.push(n);
    },
  });
  const actOps = (pn) => ({
    update: async (n) => { snap('pm_activities', 'activity_id', n.ex); await activityService.updateActivity(n.ex.id, projectId, userId, bodyOf(n), isAdmin); },
    create: async (n) => {
      const a = await activityService.createActivity(pn.id, projectId, userId, {
        name: n.name, plannedStart: n.fields.plannedStart, plannedEnd: n.fields.plannedEnd, weightage: n.weightFinal, ownerId: n.fields.ownerId || null,
      });
      created.acts.push(a.activityId); n.id = a.activityId; added.activities++;
    },
    children: (n) => doGroup(n.children, taskOps(n)),
  });
  const phaseOps = {
    update: async (n) => { snap('pm_phases', 'phase_id', n.ex); await phaseService.updatePhase(n.ex.id, projectId, userId, bodyOf(n), isAdmin); },
    create: async (n) => {
      const p = await phaseService.createPhase(projectId, userId, { name: n.name, plannedStart: n.fields.plannedStart, plannedEnd: n.fields.plannedEnd, weightage: n.weightFinal });
      created.phases.push(p.phaseId); n.id = p.phaseId; added.phases++;
    },
    children: (n) => doGroup(n.children, actOps(n)),
  };

  try {
    await doGroup(plan.phaseNodes, phaseOps);
  } catch (err) {
    try { await undo(created, snaps); }
    catch (cleanupErr) { console.error('[pm:import] merge rollback failed:', cleanupErr.message); err.message += ' (Some changes could not be undone — please check the project.)'; }
    throw err;
  }

  // From here on the structure is in place: what follows is reported, not rolled back.
  const warnings = [...plan.warnings];
  const { acts, tasks } = flatten(plan);
  const tell = (what, err) => warnings.push({ row: 0, column: '', message: `${what}: ${err.message}` });
  for (const a of acts.filter(x => x.src && !x.isNew && x.later.ownerId)) {
    try { await activityService.updateActivity(a.ex.id, projectId, userId, { ownerId: a.later.ownerId }, isAdmin); } catch (e) { tell(`Could not set the owner of activity "${a.name}"`, e); }
  }
  for (const t of tasks.filter(x => x.src && !x.isNew && (x.later.assigneeIds || []).length)) {
    for (const uid of t.later.assigneeIds) {
      try { await taskService.sendAssignmentRequest(t.ex.id, uid, projectId, userId); } catch (e) { tell(`Could not send an assignment request for task "${t.name}"`, e); }
    }
  }
  let statusUpdates = 0;
  for (const t of tasks.filter(x => x.src && x.later.status)) {
    try { await taskService.updateTaskStatus(t.id, projectId, userId, t.later.status, 'Manager', isAdmin); statusUpdates++; } catch (e) { tell(`Could not set the status of task "${t.name}" to ${t.later.status}`, e); }
  }

  const updated = { phases: 0, activities: 0, tasks: 0 };
  for (const p of plan.phaseNodes) if (isChanged(p)) updated.phases++;
  for (const a of acts) if (isChanged(a)) updated.activities++;
  for (const t of tasks) if (isChanged(t)) updated.tasks++;
  const rebalanced = [...plan.phaseNodes, ...acts, ...tasks].filter(n => n.weightChange).length;
  return { imported: true, mode: 'merge', counts: { phases: added.phases, activities: added.activities, tasks: added.tasks }, added, updated, weightsChanged: rebalanced, statusUpdates, warnings: warnings.slice(0, 100) };
}

// ── The current project as an import file ────────────────────────────────────

/** Writes the project as it is now in the import format, so it can be edited in Excel and uploaded again. */
async function buildProjectWorkbook(projectId) {
  const { COLUMNS, SHEET } = imp();
  const ex = await loadExisting(projectId);
  const pool = await getPool();
  const proj = (await pool.request().input('id', sql.Int, projectId).query(`SELECT name FROM pm_projects WHERE project_id=@id AND is_deleted=0`)).recordset[0];
  if (!proj) { const e = new Error('Project not found.'); e.statusCode = 404; throw e; }

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Specula';
  const ws = wb.addWorksheet(SHEET, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = COLUMNS.map(c => ({ key: c.key, header: c.header, width: c.width }));
  const head = ws.getRow(1);
  head.height = 30;
  head.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: String(cell.value).includes('*') ? 'FFD8320C' : 'FF334456' } };
    cell.alignment = { vertical: 'middle', wrapText: true };
  });
  const letter = (k) => String.fromCharCode(65 + COLUMNS.findIndex(c => c.key === k));
  const asDate = (s) => (s ? new Date(`${s}T00:00:00Z`) : null);
  const dateKeys = ['phaseStart', 'phaseEnd', 'actStart', 'actEnd', 'taskStart', 'taskDue'];
  const put = (o) => { const row = ws.addRow(COLUMNS.map(c => (o[c.key] === undefined ? null : o[c.key]))); for (const k of dateKeys) if (o[k]) row.getCell(letter(k)).numFmt = 'yyyy-mm-dd'; };

  for (const p of ex.phases) {
    let firstPhaseRow = true;
    const acts = ex.acts.filter(a => a.phaseId === p.id);
    const phaseCells = () => { if (!firstPhaseRow) return {}; firstPhaseRow = false; return { phaseStart: asDate(p.plannedStart), phaseEnd: asDate(p.plannedEnd), phaseWeight: p.weightage ?? undefined }; };
    if (!acts.length) { put({ phase: p.name, ...phaseCells() }); continue; }
    for (const a of acts) {
      let firstActRow = true;
      const actCells = () => { if (!firstActRow) return {}; firstActRow = false; return { actStart: asDate(a.plannedStart), actEnd: asDate(a.plannedEnd), actWeight: a.weightage ?? undefined, actOwner: a.ownerEmail || undefined }; };
      const tasks = ex.tasks.filter(t => t.activityId === a.id);
      if (!tasks.length) { put({ phase: p.name, activity: a.name, ...phaseCells(), ...actCells() }); continue; }
      for (const t of tasks) {
        put({ phase: p.name, activity: a.name, ...phaseCells(), ...actCells(),
          task: t.name, priority: t.priority || undefined, taskStart: asDate(t.startDate), taskDue: asDate(t.dueDate), taskWeight: t.weightage ?? undefined,
          assignees: t.requests.filter(r => r.status !== 'Declined').map(r => r.email).join(', ') || undefined,
          description: t.description || undefined, taskStatus: existingStatusOf(t.status) });
      }
    }
  }
  const dataRows = ws.rowCount - 1;
  const lastFormatted = ws.rowCount + 200;   // fixed first: touching a cell below creates its row and would move rowCount
  for (let r = 2; r <= lastFormatted; r++) {
    for (const k of dateKeys) ws.getCell(`${letter(k)}${r}`).numFmt = 'yyyy-mm-dd';
    ws.getCell(`${letter('priority')}${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Low,Medium,High,Critical"'] };
    ws.getCell(`${letter('taskStatus')}${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: ['"To Do,Ongoing,Complete"'] };
  }
  ws.getColumn('description').alignment = { wrapText: true, vertical: 'top' };

  const help = wb.addWorksheet('How to update');
  help.getColumn(1).width = 26; help.getColumn(2).width = 100;
  const lines = [
    [`Project "${proj.name}" as it is now`, ''],
    ['What this is', 'Everything that is in the project right now, in the import format. Change it, add rows, and upload it with "Update from Excel" on the project\'s Phases tab.'],
    ['Matching', 'Rows are matched to the project BY NAME (not case-sensitive), inside the same parent. So do not rename a phase, activity or task in this file if you want to change the existing one; a changed name is read as a NEW item.'],
    ['Adding', 'Add a new row (new Phase, Activity or Task name) to add it. Leave Phase or Activity blank to mean "same as the row above".'],
    ['Updating', 'Choose "Add new items and update matching ones" when uploading. Dates, priority, status, description, owner, assignees and weights written in the file are applied; a blank cell never erases anything. A date that is already set can only be changed by an admin (others use a date-change request).'],
    ['Weights', 'Every group must total 100. If you add items and leave their weight blank, the existing items give up a proportional share. The preview lists every weight that will change.'],
    ['Not changed', 'Nothing is ever deleted by an import. Items that are not in the file stay as they are.'],
    ['Task Status', 'To Do, Ongoing or Complete. Blocked tasks are shown as To Do (Specula sets Blocked itself from dependencies).'],
  ];
  lines.forEach((l, i) => { const row = help.addRow(l); row.getCell(1).font = i === 0 ? { bold: true, size: 14 } : { bold: true }; row.getCell(1).alignment = { vertical: 'top' }; row.getCell(2).alignment = { wrapText: true, vertical: 'top' }; });
  return { wb, name: proj.name, rows: dataRows };
}

module.exports = { analyseMerge, previewMerge, runMerge, buildProjectWorkbook, planWeights };
