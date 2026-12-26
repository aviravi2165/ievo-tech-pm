import { useState, useEffect, useMemo } from 'react';
import { useTheme } from '@emotion/react';
import { CheckCircle2, Plus, Trash2 } from 'lucide-react';
import ievoLogo from '../../shell/assets/ievo-logo-transparent.png';
import speculaLogoColour from '../../assets/brand/specula-horizontal-colour.svg';
import { publicTimesheetApi } from './api/timesheetApi';
import { weekStartIso, addDays, dateForDay, fmtRange, fmtDayHeading, toIso } from './utils/week';

// "Timesheet" — the OPEN form (no Specula login). Rendered by App.js for
// /timesheet-form before the login gate, exactly like /ai-story. Unlike the
// in-app Timesheet module (My Timesheet tab), there is no account, so final
// submission is still single-shot and goes straight to the server — see
// Backend/.../services/timesheetService.js's submitPublicWeek. "Save Draft"
// here is a local-only convenience (localStorage, per device/browser, keyed
// by week): it lets someone fill a day at a time without a server round
// trip or any identity to tie a server-side draft to.
//
// Entries are grouped into one card per day (Mon-Sat) with the date fixed —
// not a day picker — so "which day is this for" is never ambiguous.
// Multiple projects on the same day are handled by adding another line
// within that day's own card, never by reassigning a row to a different day.

const PROFILE_KEY = 'specula_timesheet_profile';
function loadProfile() { try { return JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null') || {}; } catch { return {}; } }
function saveProfile(p) { try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch { /* storage blocked — just don't remember */ } }

// Public form has no account, so a "draft" is saved only on this device/browser
// (localStorage), keyed by week — there is no server round trip and nothing
// to sync across devices. Cleared once the week is actually submitted.
const DRAFT_PREFIX = 'specula_timesheet_public_draft_';
function loadDraft(weekStart) {
  try { return JSON.parse(localStorage.getItem(DRAFT_PREFIX + weekStart) || 'null'); } catch { return null; }
}
function saveDraftRows(weekStart, rows) {
  try { localStorage.setItem(DRAFT_PREFIX + weekStart, JSON.stringify(rows)); } catch { /* storage blocked — just don't remember */ }
}
function clearDraftRows(weekStart) {
  try { localStorage.removeItem(DRAFT_PREFIX + weekStart); } catch { /* ignore */ }
}

let rowSeq = 0;
// kind: 'work' (project + activity + hours) | 'leave' (leaveType, hours fixed
// server-side, no activity needed). activityChoice is a standardActivities
// value, or '__other__' to reveal the free-text taskDescription box.
const newRow = (day) => ({ localId: `r${++rowSeq}`, day, kind: 'work', projectId: '', leaveType: '', activityChoice: '', taskDescription: '', hours: '' });
const defaultRows = () => [0, 1, 2, 3, 4, 5].map(newRow);
const OTHER_ACTIVITY = '__other__';

// 0.25 -> "15 min", 1 -> "1 hr", 1.25 -> "1 hr 15 min"
function fmtHoursLabel(h) {
  const whole = Math.floor(h);
  const minutes = Math.round((h - whole) * 60);
  if (whole === 0) return `${minutes} min`;
  if (minutes === 0) return `${whole} hr${whole === 1 ? '' : 's'}`;
  return `${whole} hr${whole === 1 ? '' : 's'} ${minutes} min`;
}
// Daily total display: "6.5 / 8 hrs" while short, "8 + 1.5 hrs" once overtime.
function fmtDayTotal(total) {
  const t = Math.round(total * 100) / 100;
  if (t <= 8) return `${t} / 8 hrs`;
  return `8 + ${Math.round((t - 8) * 100) / 100} hrs`;
}

export default function PublicTimesheetPage() {
  const theme = useTheme();
  const saved = loadProfile();

  const BRAND = { navy: '#334456', red: '#D8320C', ink: '#1C2430', slate: '#4A5462', grey: '#8A939F', line: '#E2E6EB', mist: '#F4F6F8', green: '#2F7D5B' };
  const c = { ...theme.colors, onyx: BRAND.ink, ash: BRAND.slate, ashLight: BRAND.grey, greige: BRAND.mist, white: '#FFFFFF', mid: '#FFFFFF', espresso: BRAND.navy, success: BRAND.green, danger: BRAND.red, border: BRAND.line };
  const edge = '#C5CCD4';
  const label = { display: 'block', fontSize: 12, color: c.ash, fontWeight: 500, marginBottom: 5 };
  const input = { width: '100%', boxSizing: 'border-box', background: c.mid, border: `1px solid ${edge}`, borderRadius: theme.radius.sm, padding: '10px 12px', color: c.onyx, fontSize: 15, fontFamily: theme.font.body, outline: 'none' };
  const field = { marginBottom: 16 };
  const req = <span style={{ color: BRAND.red }}>*</span>;

  const [options, setOptions] = useState(null);
  const [optionsError, setOptionsError] = useState('');
  useEffect(() => { publicTimesheetApi.options().then(setOptions).catch(() => setOptionsError('Could not load the form. Please refresh the page.')); }, []);

  const [employeeName, setEmployeeName] = useState(saved.employeeName || '');
  const [deptId, setDeptId] = useState(saved.deptId ? String(saved.deptId) : '');
  const [weekStart, setWeekStart] = useState(() => weekStartIso(toIso(new Date())));
  const [rows, setRows] = useState(defaultRows);
  const [website, setWebsite] = useState(''); // honeypot — hidden from people

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [done, setDone] = useState(null); // null | { totalHours }

  // Restore this device's draft for whichever week is selected (including on
  // first load) — or start blank if this device has none for that week.
  useEffect(() => {
    const draft = loadDraft(weekStart);
    setRows(draft && draft.length ? draft.map(r => ({ ...r, localId: `r${++rowSeq}` })) : defaultRows());
    setNotice('');
    setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekStart]);

  const saveDraft = () => {
    saveDraftRows(weekStart, rows);
    saveProfile({ employeeName: employeeName.trim(), deptId });
    setError('');
    setNotice('Draft saved on this device — come back later on this same browser to continue (not synced across devices).');
  };

  const weekEnd = useMemo(() => addDays(weekStart, 5), [weekStart]);
  const dayGroups = useMemo(() => [0, 1, 2, 3, 4, 5].map(d => ({ day: d, rows: rows.filter(r => r.day === d) })), [rows]);

  const updateRow = (localId, patch) => setRows(rs => rs.map(r => (r.localId === localId ? { ...r, ...patch } : r)));
  const addRowForDay = (day) => setRows(rs => [...rs, newRow(day)]);
  const deleteRow = (localId) => {
    if (!window.confirm('Delete this entry?')) return;
    setRows(rs => rs.filter(r => r.localId !== localId));
  };
  const copyDayTo = (sourceDay, targetDay) => {
    const sourceRows = rows.filter(r => r.day === sourceDay);
    if (!sourceRows.length) return;
    setRows(rs => [...rs, ...sourceRows.map(r => ({ ...r, localId: `r${++rowSeq}`, day: targetDay }))]);
  };

  // Project/Leave is one dropdown — "leave:<type>" selects a Leave/Holiday
  // row instead of a real project (fixed hours, no activity needed).
  const handleKindChange = (r, value) => {
    if (value.startsWith('leave:')) {
      const leaveType = value.slice('leave:'.length);
      const lt = (options?.leaveTypes || []).find(x => x.value === leaveType);
      const hours = lt ? String(lt.hours) : '';
      if (lt && lt.hours >= 8) {
        // A full day off replaces every other entry on that day.
        setRows(rs => rs.filter(x => x.day !== r.day || x.localId === r.localId).map(x => (x.localId === r.localId ? { ...x, kind: 'leave', leaveType, projectId: '', activityChoice: '', taskDescription: '', hours } : x)));
      } else {
        updateRow(r.localId, { kind: 'leave', leaveType, projectId: '', activityChoice: '', taskDescription: '', hours });
      }
    } else {
      updateRow(r.localId, { kind: 'work', projectId: value, leaveType: '' });
    }
  };
  const handleActivityChange = (r, value) => {
    updateRow(r.localId, value === OTHER_ACTIVITY ? { activityChoice: value, taskDescription: '' } : { activityChoice: value, taskDescription: value });
  };

  const activeRows = useMemo(() => rows.filter(r => (
    r.kind === 'leave' ? !!r.leaveType : (r.projectId && r.hours)
  )), [rows]);
  const totalHours = useMemo(() => activeRows.reduce((s, r) => s + (Number(r.hours) || 0), 0), [activeRows]);
  const dayTotals = useMemo(() => {
    const t = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const r of activeRows) t[r.day] = (t[r.day] || 0) + (Number(r.hours) || 0);
    return t;
  }, [activeRows]);

  const resetForm = () => {
    setRows(defaultRows());
    setDone(null);
    setError('');
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!employeeName.trim()) { setError('Please enter your name.'); return; }
    if (!deptId) { setError('Please select a department.'); return; }
    if (activeRows.length === 0) { setError('Add at least one entry with a project and time spent.'); return; }
    for (const r of activeRows) {
      if (r.kind === 'work' && !r.taskDescription.trim()) { setError('Every project entry needs an activity selected (or described, under "Other").'); return; }
    }
    const badDays = [0, 1, 2, 3, 4, 5].filter(d => (dayTotals[d] || 0) < 8 || (dayTotals[d] || 0) > 10);
    if (badDays.length) {
      setError(`Every day must total between 8 and 10 hours before you can submit — ${badDays.map(d => `${fmtDayHeading(weekStart, d)}: ${dayTotals[d] || 0}h`).join('; ')}.`);
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      saveProfile({ employeeName: employeeName.trim(), deptId });
      const result = await publicTimesheetApi.submit({
        employeeName: employeeName.trim(),
        deptId: parseInt(deptId, 10),
        weekStartDate: weekStart,
        website,
        entries: activeRows.map(r => (r.kind === 'leave' ? {
          date: dateForDay(weekStart, r.day),
          entryType: 'leave',
          leaveType: r.leaveType,
        } : {
          date: dateForDay(weekStart, r.day),
          entryType: 'work',
          projectId: parseInt(r.projectId, 10),
          taskDescription: r.taskDescription.trim(),
          hours: parseFloat(r.hours),
        })),
      });
      clearDraftRows(weekStart);
      setDone({ totalHours: result.totalHours });
    } catch (err) {
      setError(err?.response?.data?.error || 'Could not submit your timesheet. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ height: '100%', overflowY: 'auto', background: c.greige, position: 'relative' }}>
      <div aria-hidden="true" style={{
        position: 'fixed', inset: 0, zIndex: 0, pointerEvents: 'none',
        backgroundImage: `url(${ievoLogo})`, backgroundRepeat: 'no-repeat', backgroundPosition: 'center',
        backgroundSize: 'min(80vw, 760px) auto', opacity: 0.07,
      }} />
      <div style={{ maxWidth: 760, margin: '0 auto', padding: '28px 16px 40px', position: 'relative', zIndex: 1 }}>
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 18,
          background: c.white, border: '1px solid #DDD6CC', borderRadius: theme.radius.lg, padding: '2px clamp(10px, 3vw, 18px)',
        }}>
          <a href="/Specula_The_Name.pdf" target="_blank" rel="noopener noreferrer" title="About the name Specula"
            style={{ display: 'flex', alignItems: 'center', textDecoration: 'none', minWidth: 0 }}>
            <img src={speculaLogoColour} alt="Specula" draggable={false} style={{ height: 'clamp(50px, 11vw, 62px)', width: 'auto', display: 'block' }} />
          </a>
          <img src={ievoLogo} alt="I.EVO" style={{ height: 32, width: 'auto', maxWidth: '40%', flexShrink: 1 }} />
        </div>

        <div style={{ background: c.white, border: `1px solid ${edge}`, borderRadius: theme.radius.lg, padding: 'clamp(18px, 4vw, 28px) clamp(16px, 4vw, 28px) 32px' }}>
          {done ? (
            <div style={{ textAlign: 'center', padding: '24px 8px' }}>
              <CheckCircle2 size={44} color={c.success} strokeWidth={1.8} />
              <div style={{ fontSize: 20, fontWeight: 800, color: c.onyx, margin: '10px 0 6px' }}>Timesheet submitted!</div>
              <div style={{ fontSize: 14, color: c.ash, lineHeight: 1.6, maxWidth: 460, margin: '0 auto 22px' }}>
                Thanks {employeeName.trim()} — {done.totalHours} hour{done.totalHours === 1 ? '' : 's'} logged for the week of {fmtRange(weekStart, weekEnd)}.
              </div>
              <button type="button" onClick={resetForm}
                style={{ background: BRAND.navy, color: c.white, border: 'none', borderRadius: theme.radius.sm, padding: '10px 18px', fontSize: 13.5, fontWeight: 700, cursor: 'pointer' }}>
                Submit another week
              </button>
            </div>
          ) : optionsError ? (
            <div style={{ color: c.danger, fontSize: 14, padding: 20 }}>{optionsError}</div>
          ) : !options ? (
            <div style={{ color: c.ash, fontSize: 14, padding: 20 }}>Loading…</div>
          ) : (
            <form onSubmit={submit} noValidate>
              <h1 style={{ fontFamily: theme.font.display, fontSize: 'clamp(24px, 6vw, 32px)', fontWeight: 500, lineHeight: 1.2, color: BRAND.ink, margin: '0 0 12px' }}>Weekly Timesheet</h1>
              <p style={{ fontSize: 14, color: c.ash, lineHeight: 1.6, margin: '0 0 16px' }}>
                Log the hours you spent on each project this week. No login needed — just enter your name and department below.
              </p>

              {/* Week + total hours — kept at the top for visibility. */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, background: c.greige, border: `1px solid ${edge}`, borderRadius: theme.radius.sm, padding: '10px 16px', marginBottom: 20 }}>
                <div style={{ fontSize: 15, fontWeight: 800, color: BRAND.ink }}>{fmtRange(weekStart, weekEnd)}</div>
                <div style={{ fontSize: 13, color: c.ash }}>Total this week: <strong style={{ color: BRAND.ink }}>{totalHours}/48</strong></div>
              </div>

              <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                <div style={{ ...field, flex: '1 1 220px' }}>
                  <label style={label} htmlFor="t-name">Employee Name {req}</label>
                  <input id="t-name" style={input} value={employeeName} onChange={e => setEmployeeName(e.target.value)} maxLength={150} placeholder="Your full name" list="t-employee-names" />
                  <datalist id="t-employee-names">
                    {(options.employeeNames || []).map(n => <option key={n} value={n} />)}
                  </datalist>
                </div>
                <div style={{ ...field, flex: '1 1 220px' }}>
                  <label style={label} htmlFor="t-dept">Department {req}</label>
                  <select id="t-dept" style={input} value={deptId} onChange={e => setDeptId(e.target.value)}>
                    <option value="">Select…</option>
                    {options.departments.map(d => <option key={d.deptId} value={d.deptId}>{d.deptName}</option>)}
                  </select>
                </div>
                <div style={{ ...field, flex: '1 1 220px' }}>
                  <label style={label} htmlFor="t-week">Week</label>
                  <input id="t-week" type="date" style={input} value={weekStart} onChange={e => setWeekStart(weekStartIso(e.target.value))} />
                  <div style={{ fontSize: 11.5, color: c.ash, marginTop: 4 }}>{fmtRange(weekStart, weekEnd)}</div>
                </div>
              </div>

              <div style={{ fontSize: 15, fontWeight: 700, color: BRAND.ink, margin: '8px 0 14px' }}>Daily entries</div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 18, marginBottom: 20 }}>
                {dayGroups.map(({ day, rows: dayRows }) => {
                  const hasFullDayLeave = dayRows.some(r => r.kind === 'leave' && Number(r.hours) >= 8);
                  return (
                  <div key={day} style={{ border: `1px solid ${edge}`, borderRadius: theme.radius.sm, background: c.greige, padding: '16px 16px 14px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 700, color: BRAND.ink }}>
                        {fmtDayHeading(weekStart, day)}
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 700, color: (dayTotals[day] || 0) > 10 ? c.danger : (dayTotals[day] || 0) >= 8 ? c.success : c.ash }}>
                        {fmtDayTotal(dayTotals[day] || 0)}
                      </div>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                      {dayRows.map(r => {
                        const dayHasOtherActiveRow = dayRows.some(x => x.localId !== r.localId && (x.kind === 'leave' ? !!x.leaveType : (x.projectId && x.hours)));
                        const leaveOptions = dayHasOtherActiveRow ? [] : (options.leaveTypes || []);
                        return (
                        <div key={r.localId} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                          <div style={{ flex: '2 1 200px' }}>
                            <select value={r.kind === 'leave' ? `leave:${r.leaveType}` : r.projectId} onChange={e => handleKindChange(r, e.target.value)} style={input}>
                              <option value="">Select project…</option>
                              {leaveOptions.length > 0 && (
                                <optgroup label="Leave / Holiday">
                                  {leaveOptions.map(lt => <option key={lt.value} value={`leave:${lt.value}`}>{lt.label} ({lt.hours}h)</option>)}
                                </optgroup>
                              )}
                              <optgroup label="Projects">
                                {options.projects.map(p => <option key={p.projectId} value={p.projectId}>{p.projectName}</option>)}
                              </optgroup>
                            </select>
                          </div>
                          {r.kind === 'leave' ? (
                            <div style={{ flex: '4 1 300px', minHeight: 44, display: 'flex', alignItems: 'center', fontSize: 13.5, color: c.ash }}>
                              {fmtHoursLabel(Number(r.hours) || 0)} — no activity needed for a leave/holiday entry.
                            </div>
                          ) : (
                            <>
                              <div style={{ flex: '3 1 240px' }}>
                                <select value={r.activityChoice} onChange={e => handleActivityChange(r, e.target.value)} style={input}>
                                  <option value="">What did you work on…</option>
                                  {options.standardActivities.map(a => <option key={a} value={a}>{a}</option>)}
                                  <option value={OTHER_ACTIVITY}>Other</option>
                                </select>
                                {r.activityChoice === OTHER_ACTIVITY && (
                                  <textarea value={r.taskDescription} onChange={e => updateRow(r.localId, { taskDescription: e.target.value })} placeholder="Describe the activity" rows={3} style={{ ...input, marginTop: 8, resize: 'vertical', minHeight: 76, fontFamily: theme.font.body }} />
                                )}
                              </div>
                              <div style={{ flex: '1 1 150px' }}>
                                <select value={r.hours} onChange={e => updateRow(r.localId, { hours: e.target.value })} style={input}>
                                  <option value="">Time spent…</option>
                                  {options.hourOptions.map(h => <option key={h} value={h}>{fmtHoursLabel(h)}</option>)}
                                </select>
                              </div>
                            </>
                          )}
                          <button type="button" onClick={() => deleteRow(r.localId)} title="Delete this entry"
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: c.ash, padding: '9px 4px', display: 'flex', alignItems: 'center' }}>
                            <Trash2 size={16} />
                          </button>
                        </div>
                        );
                      })}
                    </div>
                    {hasFullDayLeave ? (
                      <div style={{ fontSize: 12, color: c.ash, marginTop: 12 }}>
                        This day is a full day off — no project entries can be added.
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 12 }}>
                        <button type="button" onClick={() => addRowForDay(day)}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: c.white, color: BRAND.navy, border: `1px solid ${BRAND.navy}`, borderRadius: theme.radius.sm, padding: '6px 12px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}>
                          <Plus size={13} /> Add another project for this day
                        </button>
                        <select value="" onChange={e => { if (e.target.value !== '') copyDayTo(day, Number(e.target.value)); }}
                          style={{ ...input, width: 'auto', fontSize: 12.5, padding: '6px 10px' }}>
                          <option value="">Copy this day to…</option>
                          {[0, 1, 2, 3, 4, 5].filter(d => d !== day).map(d => <option key={d} value={d}>{fmtDayHeading(weekStart, d)}</option>)}
                        </select>
                      </div>
                    )}
                  </div>
                  );
                })}
              </div>

              {/* Honeypot — invisible to people, bots tend to fill every field. */}
              <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
                <label>Website <input tabIndex={-1} autoComplete="off" value={website} onChange={e => setWebsite(e.target.value)} name="website" /></label>
              </div>

              {notice && <div style={{ color: c.success, fontSize: 13, marginBottom: 12 }}>{notice}</div>}
              {error && <div role="alert" style={{ color: c.danger, fontSize: 13, marginBottom: 12 }}>{error}</div>}

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button type="button" onClick={saveDraft} disabled={submitting}
                  style={{ flex: '1 1 160px', background: c.white, color: BRAND.navy, border: `1px solid ${BRAND.navy}`, borderRadius: theme.radius.sm, padding: '12px 18px', fontSize: 14.5, fontWeight: 700, cursor: 'pointer' }}>
                  Save Draft
                </button>
                <button type="submit" disabled={submitting}
                  style={{ flex: '2 1 220px', background: BRAND.navy, color: c.white, border: 'none', borderRadius: theme.radius.sm, padding: '12px 18px', fontSize: 14.5, fontWeight: 700, cursor: submitting ? 'default' : 'pointer', opacity: submitting ? 0.6 : 1 }}>
                  {submitting ? 'Submitting…' : 'Submit Weekly Timesheet'}
                </button>
              </div>
              <div style={{ fontSize: 11.5, color: c.ash, marginTop: 8 }}>
                Draft is saved only in this browser, on this device — it isn't synced to any account or other device.
              </div>
            </form>
          )}
        </div>

        <footer style={{ marginTop: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', fontSize: 12, color: BRAND.grey }}>
          <span>Specula · CTO Office Projects &amp; Programs</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <img src={ievoLogo} alt="I.EVO" style={{ height: 16, width: 'auto' }} />
            <span>Iraj Evolution Design Company Private Limited</span>
          </span>
        </footer>
      </div>
    </div>
  );
}
