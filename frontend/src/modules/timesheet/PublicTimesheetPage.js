import { useState, useEffect, useMemo } from 'react';
import { useTheme } from '@emotion/react';
import { CheckCircle2, Plus } from 'lucide-react';
import ievoLogo from '../../shell/assets/ievo-logo-transparent.png';
import speculaLogoColour from '../../assets/brand/specula-horizontal-colour.svg';
import { publicTimesheetApi } from './api/timesheetApi';
import { weekStartIso, addDays, dateForDay, fmtRange, fmtDayHeading, toIso } from './utils/week';

// "Timesheet" — the OPEN form (no Specula login). Rendered by App.js for
// /timesheet-form before the login gate, exactly like /ai-story. Unlike the
// in-app Timesheet module (My Timesheet tab), there is no account to save a
// draft against, so this is a single-shot submit — see
// Backend/.../services/timesheetService.js's submitPublicWeek.
//
// Entries are grouped into one card per day (Mon-Sat) with the date fixed —
// not a day picker — so "which day is this for" is never ambiguous.
// Multiple projects on the same day are handled by adding another line
// within that day's own card, never by reassigning a row to a different day.

const PROFILE_KEY = 'specula_timesheet_profile';
function loadProfile() { try { return JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null') || {}; } catch { return {}; } }
function saveProfile(p) { try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch { /* storage blocked — just don't remember */ } }

let rowSeq = 0;
const newRow = (day) => ({ localId: `r${++rowSeq}`, day, projectId: '', taskDescription: '', hours: '' });
const defaultRows = () => [0, 1, 2, 3, 4, 5].map(newRow);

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
  const [done, setDone] = useState(null); // null | { totalHours }

  const weekEnd = useMemo(() => addDays(weekStart, 5), [weekStart]);
  const dayGroups = useMemo(() => [0, 1, 2, 3, 4, 5].map(d => ({ day: d, rows: rows.filter(r => r.day === d) })), [rows]);

  const updateRow = (localId, patch) => setRows(rs => rs.map(r => (r.localId === localId ? { ...r, ...patch } : r)));
  const addRowForDay = (day) => setRows(rs => [...rs, newRow(day)]);

  const activeRows = useMemo(() => rows.filter(r => r.projectId && r.hours), [rows]);
  const totalHours = useMemo(() => activeRows.reduce((s, r) => s + (Number(r.hours) || 0), 0), [activeRows]);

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
      if (!r.taskDescription.trim()) { setError('Every entry with a project needs a task/activity description.'); return; }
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
        entries: activeRows.map(r => ({
          date: dateForDay(weekStart, r.day),
          projectId: parseInt(r.projectId, 10),
          taskDescription: r.taskDescription.trim(),
          hours: parseInt(r.hours, 10),
        })),
      });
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
              <p style={{ fontSize: 14, color: c.ash, lineHeight: 1.6, margin: '0 0 24px' }}>
                Log the hours you spent on each project this week. No login needed — just enter your name and department below.
              </p>

              <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                <div style={{ ...field, flex: '1 1 220px' }}>
                  <label style={label} htmlFor="t-name">Employee Name {req}</label>
                  <input id="t-name" style={input} value={employeeName} onChange={e => setEmployeeName(e.target.value)} maxLength={150} placeholder="Your full name" />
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
                {dayGroups.map(({ day, rows: dayRows }) => (
                  <div key={day} style={{ border: `1px solid ${edge}`, borderRadius: theme.radius.sm, background: c.greige, padding: '16px 16px 14px' }}>
                    <div style={{ fontSize: 13.5, fontWeight: 700, color: BRAND.ink, marginBottom: 12 }}>
                      {fmtDayHeading(weekStart, day)}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                      {dayRows.map(r => (
                        <div key={r.localId} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                          <div style={{ flex: '2 1 200px' }}>
                            <select value={r.projectId} onChange={e => updateRow(r.localId, { projectId: e.target.value })} style={input}>
                              <option value="">Select project…</option>
                              {options.projects.map(p => <option key={p.projectId} value={p.projectId}>{p.projectName}</option>)}
                            </select>
                          </div>
                          <div style={{ flex: '3 1 240px' }}>
                            <textarea value={r.taskDescription} onChange={e => updateRow(r.localId, { taskDescription: e.target.value })} placeholder="What did you work on?" rows={3} style={{ ...input, resize: 'vertical', minHeight: 76, fontFamily: theme.font.body }} />
                          </div>
                          <div style={{ flex: '1 1 130px' }}>
                            <select value={r.hours} onChange={e => updateRow(r.localId, { hours: e.target.value })} style={input}>
                              <option value="">Time spent…</option>
                              {options.hourOptions.map(h => <option key={h} value={h}>{h} Hour{h > 1 ? 's' : ''}</option>)}
                            </select>
                          </div>
                        </div>
                      ))}
                    </div>
                    <button type="button" onClick={() => addRowForDay(day)}
                      style={{ marginTop: 12, display: 'inline-flex', alignItems: 'center', gap: 5, background: c.white, color: BRAND.navy, border: `1px solid ${BRAND.navy}`, borderRadius: theme.radius.sm, padding: '6px 12px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}>
                      <Plus size={13} /> Add another project for this day
                    </button>
                  </div>
                ))}
              </div>

              <div style={{ fontSize: 14, color: c.onyx, marginBottom: 18 }}>
                Total this week: <strong>{totalHours}h</strong>
              </div>

              {/* Honeypot — invisible to people, bots tend to fill every field. */}
              <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
                <label>Website <input tabIndex={-1} autoComplete="off" value={website} onChange={e => setWebsite(e.target.value)} name="website" /></label>
              </div>

              {error && <div role="alert" style={{ color: c.danger, fontSize: 13, marginBottom: 12 }}>{error}</div>}

              <button type="submit" disabled={submitting}
                style={{ width: '100%', background: BRAND.navy, color: c.white, border: 'none', borderRadius: theme.radius.sm, padding: '12px 18px', fontSize: 14.5, fontWeight: 700, cursor: submitting ? 'default' : 'pointer', opacity: submitting ? 0.6 : 1 }}>
                {submitting ? 'Submitting…' : 'Submit Weekly Timesheet'}
              </button>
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
