'use strict';

const { getPool, sql } = require('../../../config/db');
const { sendMail } = require('../../../Shared/mailer');

// ── IST day boundaries ───────────────────────────────────────────────────────
// India has no DST, so "IST" is always a fixed UTC+5:30 offset — no tz
// database needed to compute it. changed_at/created_at are stored as
// datetimeoffset, so comparing against these UTC instants is correct
// regardless of what timezone the DB server itself runs in.
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function istDayBounds(now = new Date()) {
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const istMidnightUtcMs = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate());
  const todayStart    = new Date(istMidnightUtcMs - IST_OFFSET_MS);
  const tomorrowStart = new Date(todayStart.getTime() + 24 * 60 * 60 * 1000);
  return { todayStart, tomorrowStart };
}

function istDateLabel(now = new Date()) {
  return new Date(now.getTime() + IST_OFFSET_MS).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  });
}

// ── Status vocabulary ────────────────────────────────────────────────────────
// pm_tasks.status is one of: 'To Do','In Progress','In Review','Done','Blocked'
// (see CK_pm_tasks_status). Mapped to the plain-English labels the digest
// uses so leadership doesn't need to know the app's internal status names.
const STATUS_LABELS = {
  'To Do':       'Not Started',
  'In Progress': 'Ongoing',
  'In Review':   'In Review',
  'Done':        'Completed',
  'Blocked':     'Blocked',
};
const NOT_EXISTS_LABEL = 'Not Started'; // task hadn't been created yet as of yesterday

function label(status) {
  return STATUS_LABELS[status] || status || NOT_EXISTS_LABEL;
}

// ── Data gathering ──────────────────────────────────────────────────────────

/**
 * For every non-deleted task under a non-deleted project/phase/activity,
 * returns:
 *   - its current status (= "today")
 *   - the status it held immediately before today (its last status_changed
 *     audit row before todayStart's new_value — or, if none, 'To Do' when
 *     the task already existed before today, since nothing changed it)
 *   - whether a status_changed audit row landed today (changedToday)
 *   - whether the task itself was created today (createdToday)
 */
async function getTaskStatusWindow(todayStart, tomorrowStart) {
  const pool = await getPool();
  const result = await pool.request()
    .input('todayStart',    sql.DateTimeOffset, todayStart)
    .input('tomorrowStart', sql.DateTimeOffset, tomorrowStart)
    .query(`
      SELECT
        t.task_id      AS taskId,
        t.name         AS taskName,
        t.status       AS currentStatus,
        t.created_at   AS createdAt,
        p.project_id   AS projectId,
        p.name         AS projectName,
        pre.new_value  AS statusBeforeToday,
        CASE WHEN changedToday.cnt > 0 THEN 1 ELSE 0 END AS changedToday
      FROM dbo.pm_tasks t
      INNER JOIN dbo.pm_activities a ON a.activity_id = t.activity_id AND a.is_deleted = 0
      INNER JOIN dbo.pm_phases     ph ON ph.phase_id   = a.phase_id    AND ph.is_deleted = 0
      INNER JOIN dbo.pm_projects   p  ON p.project_id  = ph.project_id AND p.is_deleted  = 0
      OUTER APPLY (
        SELECT TOP 1 al.new_value
        FROM dbo.pm_audit_log al
        WHERE al.entity_type = 'task' AND al.entity_id = t.task_id
          AND al.action = 'status_changed' AND al.field_changed = 'status'
          AND al.changed_at < @todayStart
        ORDER BY al.changed_at DESC
      ) pre
      OUTER APPLY (
        SELECT COUNT(*) AS cnt
        FROM dbo.pm_audit_log al2
        WHERE al2.entity_type = 'task' AND al2.entity_id = t.task_id
          AND al2.action = 'status_changed' AND al2.field_changed = 'status'
          AND al2.changed_at >= @todayStart AND al2.changed_at < @tomorrowStart
      ) changedToday
      WHERE t.is_deleted = 0
      ORDER BY p.project_id, t.task_id
    `);
  return result.recordset;
}

// ── Compose: rows -> { projectName -> [ {taskName, yesterday, today} ] } ─────

/**
 * Pure function — no I/O — so it's independently testable.
 * Only returns tasks that (a) actually changed status today, or were
 * created today, AND (b) have a yesterday-vs-today label that differs.
 */
function buildDigestData(rows, todayStart) {
  const byProject = new Map(); // projectId -> { projectName, tasks: [] }
  const todayStartMs = todayStart.getTime();

  for (const row of rows) {
    const createdToday = row.statusBeforeToday == null
      && new Date(row.createdAt).getTime() >= todayStartMs;

    const relevant = row.changedToday === 1 || createdToday;
    if (!relevant) continue;

    const yesterdayStatus = row.statusBeforeToday; // null => didn't exist yet, or no prior change recorded
    const yesterdayLabel  = row.statusBeforeToday ? label(row.statusBeforeToday) : NOT_EXISTS_LABEL;
    const todayLabel       = label(row.currentStatus);

    if (yesterdayLabel === todayLabel) continue; // no real change to report

    if (!byProject.has(row.projectId)) {
      byProject.set(row.projectId, { projectName: row.projectName, tasks: [] });
    }
    byProject.get(row.projectId).tasks.push({
      taskName: row.taskName,
      yesterday: yesterdayLabel,
      today: todayLabel,
    });
  }

  return byProject;
}

// ── Email rendering ───────────────────────────────────────────────────────

function renderEmail(byProject, dateLabel) {
  const subject = `Daily Project Activity Digest – ${dateLabel}`;

  if (byProject.size === 0) {
    const text = 'No significant project activity recorded today.';
    const html = `<p style="font-family:Arial,sans-serif;font-size:14px;color:#333;">${text}</p>`;
    return { subject, html, text };
  }

  const textLines = [];
  const htmlParts = [];

  for (const { projectName, tasks } of byProject.values()) {
    textLines.push(`Project: ${projectName}`, '');
    htmlParts.push(
      `<h3 style="font-family:Arial,sans-serif;font-size:15px;color:#111;margin:20px 0 8px;">Project: ${escapeHtml(projectName)}</h3>`
    );
    htmlParts.push('<table style="width:100%;border-collapse:collapse;font-family:Arial,sans-serif;font-size:13px;">');
    tasks.forEach((t, i) => {
      textLines.push(`${i + 1}. ${t.taskName}`);
      textLines.push(`   - Yesterday: ${t.yesterday}`);
      textLines.push(`   - Today: ${t.today}`);
      textLines.push('');
      htmlParts.push(`
        <tr style="border-bottom:1px solid #eee;">
          <td style="padding:6px 8px;color:#111;">${i + 1}. ${escapeHtml(t.taskName)}</td>
          <td style="padding:6px 8px;color:#777;white-space:nowrap;">${escapeHtml(t.yesterday)} → ${escapeHtml(t.today)}</td>
        </tr>`);
    });
    htmlParts.push('</table>');
  }

  const text = textLines.join('\n').trim();
  const html = `<div style="font-family:Arial,sans-serif;">${htmlParts.join('\n')}</div>`;
  return { subject, html, text };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// ── Delivery log ──────────────────────────────────────────────────────────

async function logDigestRun({ runDate, recipient, status, projectCount, taskCount, errorMessage }) {
  const pool = await getPool();
  await pool.request()
    .input('runDate',      sql.Date,          runDate)
    .input('recipient',    sql.NVarChar,      recipient)
    .input('status',       sql.VarChar,       status)
    .input('projectCount', sql.Int,           projectCount)
    .input('taskCount',    sql.Int,           taskCount)
    .input('errorMessage', sql.NVarChar(sql.MAX), errorMessage || null)
    .query(`
      MERGE dbo.pm_daily_digest_log AS target
      USING (SELECT @runDate AS run_date) AS src
        ON target.run_date = src.run_date
      WHEN MATCHED THEN UPDATE SET
        recipient = @recipient, status = @status, project_count = @projectCount,
        task_count = @taskCount, error_message = @errorMessage, sent_at = SYSDATETIMEOFFSET()
      WHEN NOT MATCHED THEN INSERT (run_date, recipient, status, project_count, task_count, error_message)
        VALUES (@runDate, @recipient, @status, @projectCount, @taskCount, @errorMessage);
    `);
}

// ── Main entry point ─────────────────────────────────────────────────────

/**
 * Builds and sends the daily digest email for "today" (IST). Safe to call
 * manually (e.g. for testing) as well as from the cron job — always logs
 * the attempt to pm_daily_digest_log either way.
 */
async function runDailyDigestJob(now = new Date()) {
  const recipient = process.env.DAILY_DIGEST_RECIPIENT;
  if (!recipient) {
    console.log('[dailyDigest] DAILY_DIGEST_RECIPIENT not set — skipping.');
    return { skipped: true };
  }

  const { todayStart, tomorrowStart } = istDayBounds(now);
  const runDateSql = toIsoDate(todayStart, IST_OFFSET_MS);

  let byProject, dateLabel;
  try {
    const rows = await getTaskStatusWindow(todayStart, tomorrowStart);
    byProject = buildDigestData(rows, todayStart);
    dateLabel = istDateLabel(now);
  } catch (err) {
    console.error('[dailyDigest] failed to build digest data:', err.message);
    await logDigestRun({
      runDate: runDateSql, recipient, status: 'failed',
      projectCount: 0, taskCount: 0, errorMessage: err.message,
    }).catch(() => {});
    throw err;
  }

  const { subject, html, text } = renderEmail(byProject, dateLabel);
  const taskCount    = [...byProject.values()].reduce((sum, p) => sum + p.tasks.length, 0);
  const projectCount = byProject.size;

  try {
    await sendMail({ to: recipient, subject, html, text });
    await logDigestRun({ runDate: runDateSql, recipient, status: 'sent', projectCount, taskCount });
    console.log(`[dailyDigest] sent to ${recipient} — ${projectCount} project(s), ${taskCount} task(s).`);
    return { sent: true, projectCount, taskCount };
  } catch (err) {
    console.error('[dailyDigest] send failed:', err.message);
    await logDigestRun({
      runDate: runDateSql, recipient, status: 'failed',
      projectCount, taskCount, errorMessage: err.message,
    }).catch(() => {});
    throw err;
  }
}

function toIsoDate(utcInstantAtIstMidnight, offsetMs) {
  const ist = new Date(utcInstantAtIstMidnight.getTime() + offsetMs);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

module.exports = {
  istDayBounds,
  buildDigestData,
  renderEmail,
  runDailyDigestJob,
};
