'use strict';

/**
 * projectFlagService — the two display flags a superadmin can put on a project.
 *
 *   hidden   the project is left out of project lists and dashboards (not deleted; reachable by link)
 *   healthy  the project is shown as healthy: overdue / delay / red are suppressed everywhere they are
 *            computed (project, phases, activities, tasks, dashboard lists). Real data is untouched.
 *
 * The flags are columns added by migrate_pm_project_flags.sql. Until that has been run on a database the
 * app must keep working exactly as before, so every query asks this file for its SQL fragments and gets
 * a constant 0 when the columns are not there yet (checked now and then, not on every request).
 */

const { getPool, sql } = require('../../../config/db');
const audit = require('./auditService');

let support = { checkedAt: 0, ok: false };

async function flagsSupported() {
  if (support.ok || Date.now() - support.checkedAt < 60000) return support.ok;
  const pool = await getPool();
  const r = await pool.request().query(`SELECT COL_LENGTH('dbo.pm_projects','is_hidden') AS h, COL_LENGTH('dbo.pm_projects','is_healthy') AS y`);
  support = { checkedAt: Date.now(), ok: r.recordset[0].h !== null && r.recordset[0].y !== null };
  return support.ok;
}

/** SQL fragments for a pm_projects alias: { hidden, healthy } — real columns, or a constant 0 before the migration. */
async function sqlFlags(alias = 'p') {
  const ok = await flagsSupported();
  return { hidden: ok ? `${alias}.is_hidden` : 'CAST(0 AS BIT)', healthy: ok ? `${alias}.is_healthy` : 'CAST(0 AS BIT)', supported: ok };
}

/** Is the project (given directly, or through one of its phases / activities) marked healthy? */
async function isHealthy({ projectId, phaseId, activityId }) {
  if (!(await flagsSupported())) return false;
  const pool = await getPool();
  const req = pool.request();
  let q;
  if (projectId != null) { req.input('id', sql.Int, projectId); q = `SELECT is_healthy AS v FROM pm_projects WHERE project_id=@id`; }
  else if (phaseId != null) { req.input('id', sql.Int, phaseId); q = `SELECT p.is_healthy AS v FROM pm_phases ph JOIN pm_projects p ON p.project_id=ph.project_id WHERE ph.phase_id=@id`; }
  else if (activityId != null) { req.input('id', sql.Int, activityId); q = `SELECT p.is_healthy AS v FROM pm_activities a JOIN pm_phases ph ON ph.phase_id=a.phase_id JOIN pm_projects p ON p.project_id=ph.project_id WHERE a.activity_id=@id`; }
  else return false;
  const r = await req.query(q);
  return Boolean(r.recordset[0]?.v);
}

/**
 * Superadmin action (route-gated): set hidden and/or healthy on several projects at once.
 * `change` is { hidden?: boolean, healthy?: boolean }; whatever is left out stays as it is.
 */
async function setFlags(actorId, projectIds, change) {
  const err = (status, message) => { const e = new Error(message); e.statusCode = status; return e; };
  const ids = [...new Set((Array.isArray(projectIds) ? projectIds : []).map(Number))].filter(n => Number.isInteger(n) && n > 0);
  if (!ids.length) throw err(400, 'Choose at least one project.');
  if (ids.length > 500) throw err(400, 'Too many projects in one go (max 500).');
  const hasHidden = typeof change?.hidden === 'boolean', hasHealthy = typeof change?.healthy === 'boolean';
  if (!hasHidden && !hasHealthy) throw err(400, 'Nothing to change: send hidden and/or healthy as true or false.');
  if (!(await flagsSupported())) throw err(409, 'This feature needs a database update first (run Backend/sql/migrate_pm_project_flags.sql), then try again.');

  const pool = await getPool();
  const list = ids.join(',');
  const before = (await pool.request().query(`SELECT project_id AS id, is_hidden AS hidden, is_healthy AS healthy FROM pm_projects WHERE is_deleted=0 AND project_id IN (${list})`)).recordset;
  if (!before.length) throw err(404, 'None of those projects exist.');
  const sets = [];
  if (hasHidden) sets.push(`is_hidden=${change.hidden ? 1 : 0}`);
  if (hasHealthy) sets.push(`is_healthy=${change.healthy ? 1 : 0}`);
  // modified_at is left alone on purpose: the list is ordered by it, and hiding/marking must not reshuffle it.
  await pool.request().query(`UPDATE pm_projects SET ${sets.join(', ')} WHERE is_deleted=0 AND project_id IN (${before.map(b => b.id).join(',')})`);

  let changed = 0;
  for (const b of before) {
    const log = (action, field, oldV, newV) => audit.log({ entityType: 'project', entityId: b.id, projectId: b.id, userId: actorId, action, fieldChanged: field, oldValue: oldV, newValue: newV });
    if (hasHidden && Boolean(b.hidden) !== change.hidden) { changed++; await log(change.hidden ? 'hidden' : 'unhidden', 'is_hidden', b.hidden, change.hidden); }
    if (hasHealthy && Boolean(b.healthy) !== change.healthy) { changed++; await log(change.healthy ? 'marked_healthy' : 'healthy_mark_removed', 'is_healthy', b.healthy, change.healthy); }
  }
  return { updated: before.length, changed, missing: ids.length - before.length };
}

module.exports = { flagsSupported, sqlFlags, isHealthy, setFlags };
