'use strict';

/**
 * Weekly Timesheet summary PDF — same Specula/I.EVO branded frame as the
 * "Your AI Story" PDF (aiStoryPdf.js): page border, logo header, footer
 * strip. One page for a normal week; a long entry list flows onto extra
 * pages (border + header repeat), so callers must not assume a page count
 * — renderTimesheetPdf() reports the real one.
 */

const path = require('path');
const PDFDocument = require('pdfkit');

// Specula Brand Identity Guide v1.0 — "Documents and reports": Specula on the left of the
// header, I.EVO on the right at the same visual height; Specula Navy, Inter + Space Grotesk.
const ASSETS = path.join(__dirname, '..', '..', '..', '..', 'assets');
const SPECULA_LOGO = path.join(ASSETS, 'specula-horizontal-colour-800px.png');
const IEVO_LOGO = path.join(ASSETS, 'ievo-logo.png');
const FONTS = path.join(ASSETS, 'fonts');
const NAVY = '#334456';
const INK = '#1C2430';
const SLATE = '#4A5462';
const GREY = '#8A939F';
const LINE = '#E2E6EB';
const MIST = '#F4F6F8';
const MARGIN = 48;

const EXPECTED_WEEK_HOURS = 48; // Mon-Sat, 8h/day

function fmtDate(d) {
  if (!d) return '—';
  const dt = new Date(d);
  return dt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

function fmtDateShort(iso) {
  const dt = new Date(iso);
  return dt.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' });
}

// Resolves { buffer, pages }.
function renderTimesheetPdf(week, { deptName, source } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: MARGIN + 34, bottom: MARGIN + 20, left: MARGIN, right: MARGIN }, info: { Title: `Weekly Timesheet — ${week.employeeName}`, Author: week.employeeName } });
    doc.registerFont('Inter', path.join(FONTS, 'Inter-Regular.ttf'));
    doc.registerFont('Inter-SemiBold', path.join(FONTS, 'Inter-SemiBold.ttf'));
    doc.registerFont('SpaceGrotesk-Medium', path.join(FONTS, 'SpaceGrotesk-Medium.ttf'));
    const chunks = [];
    let pages = 1;
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve({ buffer: Buffer.concat(chunks), pages }));
    doc.on('error', reject);

    const W = doc.page.width;
    const H = doc.page.height;
    const contentW = W - MARGIN * 2;

    const frame = (first) => {
      const bottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.save();
      doc.lineWidth(1.2).strokeColor(NAVY).rect(24, 24, W - 48, H - 48).stroke();
      doc.lineWidth(0.4).strokeColor(LINE).rect(28, 28, W - 56, H - 56).stroke();
      if (!first) {
        doc.image(SPECULA_LOGO, MARGIN - 6, 30, { height: 30 });
        doc.font('Inter').fontSize(8).fillColor(SLATE).text('Weekly Timesheet (continued)', MARGIN, 41, { width: contentW, align: 'right' });
      }
      doc.font('Inter').fontSize(7.5).fillColor(GREY)
        .text('Specula · CTO Office Projects & Programs · Weekly Timesheet', MARGIN, H - 44, { width: contentW, align: 'center', lineBreak: false });
      doc.restore();
      doc.page.margins.bottom = bottom;
    };
    frame(true);
    doc.on('pageAdded', () => {
      pages += 1;
      frame(false);
      doc.font('Inter').fontSize(10.5).fillColor(INK);
      doc.x = MARGIN; doc.y = MARGIN + 34;
    });

    // ── Header ──
    const IEVO_H = 40;
    const IEVO_W = IEVO_H * (346 / 110);
    doc.image(SPECULA_LOGO, MARGIN - 10, 34, { height: 50 });
    doc.image(IEVO_LOGO, W - MARGIN - IEVO_W + 4, 39, { height: IEVO_H });
    doc.moveTo(MARGIN, 92).lineTo(W - MARGIN, 92).lineWidth(0.8).strokeColor(NAVY).stroke();

    doc.y = 108; doc.x = MARGIN;
    doc.font('SpaceGrotesk-Medium').fontSize(20).fillColor(NAVY).text('Weekly Timesheet', { width: contentW });
    doc.moveDown(0.3);
    doc.font('Inter').fontSize(9.5).fillColor(SLATE)
      .text(`${week.employeeName}  ·  ${deptName || '—'}  ·  ${week.weekStartDate} – ${week.weekEndDate}  ·  Submitted ${fmtDate(week.submittedAt)} via ${source === 'public' ? 'the public timesheet form' : 'Specula'}`, { width: contentW });
    doc.moveDown(0.8);

    // ── Facts strip ──
    const leaveTotals = {};
    (week.entries || []).forEach(e => {
      if (e.entryType === 'leave') {
        const label = e.projectName || 'Leave';
        leaveTotals[label] = (leaveTotals[label] || 0) + Number(e.hours || 0);
      }
    });
    const leaveNote = Object.entries(leaveTotals).map(([label, hrs]) => `${hrs}h ${label}`).join(', ');
    const stripY = doc.y;
    doc.save().roundedRect(MARGIN, stripY, contentW, 40, 4).fillColor(MIST).fill().restore();
    const cell = (label, value, x) => {
      doc.font('Inter').fontSize(7.5).fillColor(SLATE).text(label.toUpperCase(), x, stripY + 8, { width: contentW / 2 - 20, characterSpacing: 0.8 });
      doc.font('Inter-SemiBold').fontSize(10.5).fillColor(INK).text(value, x, stripY + 20, { width: contentW / 2 - 20 });
    };
    cell('Total hours', `${week.totalHours}/${EXPECTED_WEEK_HOURS}${leaveNote ? ` (${leaveNote})` : ''}`, MARGIN + 12);
    cell('Status', week.status === 'submitted' ? 'Submitted' : 'Draft', MARGIN + contentW / 2 + 6);
    doc.x = MARGIN; doc.y = stripY + 54;

    // ── Entries table ──
    const COL = { date: MARGIN, project: MARGIN + 85, task: MARGIN + 225, hours: MARGIN + contentW - 50 };
    const COL_W = { date: 80, project: 135, task: contentW - 85 - 135 - 50, hours: 50 };
    const ROW_H = 20;

    const drawTableHeader = () => {
      const y = doc.y;
      doc.save().rect(MARGIN, y, contentW, ROW_H, 2).fillColor(MIST).fill().restore();
      doc.font('Inter-SemiBold').fontSize(8.5).fillColor(SLATE);
      doc.text('DATE', COL.date + 6, y + 6, { width: COL_W.date - 6 });
      doc.text('PROJECT', COL.project + 6, y + 6, { width: COL_W.project - 6 });
      doc.text('TASK', COL.task + 6, y + 6, { width: COL_W.task - 6 });
      doc.text('HOURS', COL.hours, y + 6, { width: COL_W.hours - 6, align: 'right' });
      doc.y = y + ROW_H;
    };

    doc.font('Inter-SemiBold').fontSize(8.5).fillColor(NAVY).text('ENTRIES', MARGIN, doc.y, { width: contentW, characterSpacing: 1 });
    doc.moveDown(0.3);
    drawTableHeader();

    const entries = [...(week.entries || [])].sort((a, b) => String(a.entryDate).localeCompare(String(b.entryDate)));
    entries.forEach((e, i) => {
      if (doc.y > H - MARGIN - 70) {
        doc.addPage();
        drawTableHeader();
      }
      const y = doc.y;
      if (i % 2 === 1) doc.save().rect(MARGIN, y, contentW, ROW_H, 0).fillColor('#FAFBFC').fill().restore();
      doc.font('Inter').fontSize(9).fillColor(INK);
      doc.text(fmtDateShort(e.entryDate), COL.date + 6, y + 5, { width: COL_W.date - 6, lineBreak: false });
      doc.text(e.projectName || '—', COL.project + 6, y + 5, { width: COL_W.project - 6, lineBreak: false, ellipsis: true });
      doc.text(e.taskDescription || '—', COL.task + 6, y + 5, { width: COL_W.task - 6, lineBreak: false, ellipsis: true });
      doc.text(String(e.hours), COL.hours, y + 5, { width: COL_W.hours - 6, align: 'right', lineBreak: false });
      doc.moveTo(MARGIN, y + ROW_H).lineTo(MARGIN + contentW, y + ROW_H).lineWidth(0.4).strokeColor(LINE).stroke();
      doc.y = y + ROW_H;
    });

    doc.end();
  });
}

const buildTimesheetPdf = async (week, opts) => (await renderTimesheetPdf(week, opts)).buffer;

module.exports = { buildTimesheetPdf, renderTimesheetPdf };
