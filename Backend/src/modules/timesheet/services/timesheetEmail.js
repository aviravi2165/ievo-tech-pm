'use strict';

/**
 * Fire-and-forget notification sent to a single fixed address whenever a
 * weekly timesheet is actually submitted — from the in-app "Submit Weekly
 * Timesheet" action or the public, no-login form. Never fires on a draft
 * save. Reuses the shared SMTP transporter (Backend/src/Shared/mailer.js)
 * already configured for the AI Story acknowledgement emails.
 *
 * Configure the recipient via TIMESHEET_NOTIFY_EMAIL in Backend/.env
 * (comma/semicolon separated for more than one address). Left unset, this
 * silently no-ops so the feature stays opt-in per environment.
 *
 * A PDF summary of the week (same Specula/I.EVO branded layout as the
 * "Your AI Story" PDF) is attached, built by timesheetPdf.js.
 */

const { sendMail } = require('../../../Shared/mailer');
const { getPool, sql } = require('../../../config/db');
const { renderTimesheetPdf } = require('./timesheetPdf');

function escapeHtml(v) {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function recipients() {
  return String(process.env.TIMESHEET_NOTIFY_EMAIL || '')
    .split(/[,;\s]+/)
    .map(e => e.trim())
    .filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
    .join(', ');
}

async function deptName(deptId) {
  const pool = await getPool();
  const r = await pool.request().input('deptId', sql.Int, deptId).query(
    `SELECT dept_name FROM dept_master WHERE dept_id = @deptId`
  );
  return r.recordset[0]?.dept_name || '—';
}

async function notifySubmission(week, { source }) {
  const to = recipients();
  if (!to) return;

  try {
    const dept = await deptName(week.deptId);
    const subject = `Timesheet submitted — ${week.employeeName} (${week.weekStartDate} to ${week.weekEndDate})`;

    const EXPECTED_WEEK_HOURS = 48; // Mon-Sat, 8h/day
    const leaveTotals = {};
    (week.entries || []).forEach(e => {
      if (e.entryType === 'leave') {
        const label = e.projectName || 'Leave';
        leaveTotals[label] = (leaveTotals[label] || 0) + Number(e.hours || 0);
      }
    });
    const leaveNote = Object.entries(leaveTotals)
      .map(([label, hrs]) => `${hrs}h ${label}`)
      .join(', ');

    const rows = (week.entries || []).map(e => `
      <tr>
        <td style="padding:6px 10px;border-bottom:1px solid #eee">${escapeHtml(e.entryDate)}</td>
        <td style="padding:6px 10px;border-bottom:1px solid #eee">${escapeHtml(e.projectName)}</td>
        <td style="padding:6px 10px;border-bottom:1px solid #eee">${escapeHtml(e.taskDescription)}</td>
        <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:center">${e.hours}</td>
      </tr>`).join('');

    const html = `
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1C2430;max-width:640px;line-height:1.5">
        <p style="margin:0 0 10px">
          <b>${escapeHtml(week.employeeName)}</b> (${escapeHtml(dept)}) submitted a weekly timesheet
          for <b>${escapeHtml(week.weekStartDate)} – ${escapeHtml(week.weekEndDate)}</b>
          via ${source === 'public' ? 'the public timesheet form' : 'Specula'}.
        </p>
        <p style="margin:0 0 14px">Total hours: <b>${escapeHtml(week.totalHours)}/${EXPECTED_WEEK_HOURS}${leaveNote ? ` (${escapeHtml(leaveNote)})` : ''}</b></p>
        <table style="border-collapse:collapse;width:100%;font-size:13px">
          <thead>
            <tr style="background:#F4F6F8;text-align:left">
              <th style="padding:6px 10px">Date</th>
              <th style="padding:6px 10px">Project</th>
              <th style="padding:6px 10px">Task</th>
              <th style="padding:6px 10px;text-align:center">Hours</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;

    const { buffer: pdf } = await renderTimesheetPdf(week, { deptName: dept, source });
    const safeName = week.employeeName.replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || 'timesheet';
    await sendMail({
      to, subject, html,
      attachments: [
        { filename: `Timesheet - ${safeName} - ${week.weekStartDate}.pdf`, content: pdf, contentType: 'application/pdf' },
      ],
    });
  } catch (err) {
    // Submission already succeeded — a mail failure must never surface as
    // an error to the submitter, just get logged for ops to notice.
    console.error('[timesheet] submission notification email failed:', err.message);
  }
}

module.exports = { notifySubmission };
