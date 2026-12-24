import { useState, useEffect, useCallback, useMemo } from 'react';
import { useTheme } from '@emotion/react';
import { Plus, ChevronLeft, ChevronRight, CheckCircle2, Trash2 } from 'lucide-react';
import { timesheetApi } from './api/timesheetApi';
import { apiErrorMessage } from '../project-management/hooks/toastStore';
import { Btn, BtnPrimary, BtnGhost, Empty } from '../project-management/styles/shared.styles';
import { DAY_LABELS, weekStartIso, addDays, dateForDay, fmtRange, fmtDayHeading, toIso } from './utils/week';

let rowSeq = 0;
// kind: 'work' (project + activity + hours) | 'leave' (leaveType, hours fixed
// server-side, no activity needed). activityChoice is a standardActivities
// value, or '__other__' to reveal the free-text taskDescription box.
const newRow = (day) => ({ localId: `r${++rowSeq}`, day, kind: 'work', projectId: '', leaveType: '', activityChoice: '', taskDescription: '', hours: '' });
const defaultRows = () => [0, 1, 2, 3, 4, 5].map(newRow);
const OTHER_ACTIVITY = '__other__';
const LAST_DEPT_KEY = 'specula_timesheet_last_dept';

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

function input(theme, extra) {
  return {
    width: '100%', background: theme.colors.mid, border: `1px solid ${theme.colors.border}`,
    borderRadius: theme.radius.sm, padding: '7px 9px', fontSize: 12.5, color: theme.colors.onyx,
    outline: 'none', fontFamily: 'inherit', ...extra,
  };
}

function StatusPill({ status, theme }) {
  const isSubmitted = status === 'submitted';
  const color = isSubmitted ? theme.colors.success : theme.colors.copper;
  return (
    <span style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.03em', color, background: `${color}1a`, borderRadius: 10, padding: '2px 8px' }}>
      {isSubmitted ? 'Submitted' : 'Draft'}
    </span>
  );
}

export default function MyTimesheetPanel({ currentUser }) {
  const theme = useTheme();

  const [meta, setMeta] = useState(null);
  const [metaError, setMetaError] = useState('');

  const [weekStart, setWeekStart] = useState(() => weekStartIso(toIso(new Date())));
  const [employeeName, setEmployeeName] = useState(() => currentUser?.displayName || [currentUser?.firstName, currentUser?.lastName].filter(Boolean).join(' ') || '');
  const [deptId, setDeptId] = useState('');
  const [rows, setRows] = useState(defaultRows);
  const [status, setStatus] = useState(null); // null = no record yet, else 'draft' | 'submitted'
  const [submittedAt, setSubmittedAt] = useState(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false); // 'draft' | 'submit' | false
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  useEffect(() => {
    timesheetApi.getMeta()
      .then(setMeta)
      .catch(err => setMetaError(apiErrorMessage(err, 'Failed to load departments/projects.')));
  }, []);

  const loadHistory = useCallback(() => {
    setHistoryLoading(true);
    timesheetApi.getHistory().then(setHistory).catch(() => {}).finally(() => setHistoryLoading(false));
  }, []);
  useEffect(() => { loadHistory(); }, [loadHistory]);

  const loadWeek = useCallback((ws) => {
    setLoading(true); setError(''); setNotice('');
    timesheetApi.getMine(ws)
      .then(week => {
        if (week) {
          setEmployeeName(week.employeeName);
          setDeptId(String(week.deptId));
          setStatus(week.status);
          setSubmittedAt(week.submittedAt);
          const byDay = new Map();
          week.entries.forEach(e => {
            const dayIdx = Math.round((new Date(e.entryDate) - new Date(ws)) / 86400000);
            const list = byDay.get(dayIdx) || [];
            if (e.entryType === 'leave') {
              list.push({ localId: `r${++rowSeq}`, day: dayIdx, kind: 'leave', projectId: '', leaveType: e.leaveType, activityChoice: '', taskDescription: e.taskDescription, hours: String(e.hours) });
            } else {
              const isStandard = (meta?.standardActivities || []).includes(e.taskDescription);
              list.push({ localId: `r${++rowSeq}`, day: dayIdx, kind: 'work', projectId: String(e.projectId), leaveType: '', activityChoice: isStandard ? e.taskDescription : OTHER_ACTIVITY, taskDescription: e.taskDescription, hours: String(e.hours) });
            }
            byDay.set(dayIdx, list);
          });
          const loaded = [];
          for (let d = 0; d <= 5; d++) loaded.push(...(byDay.get(d) || []));
          setRows(loaded.length ? loaded : defaultRows());
        } else {
          setStatus(null);
          setSubmittedAt(null);
          setRows(defaultRows());
          // New week, nothing saved for it yet — default the department to
          // whatever was used last time, so it isn't re-picked every week.
          const lastDept = localStorage.getItem(LAST_DEPT_KEY);
          if (lastDept) setDeptId(lastDept);
        }
      })
      .catch(err => setError(apiErrorMessage(err, 'Failed to load this week.')))
      .finally(() => setLoading(false));
  }, [meta]);

  useEffect(() => { loadWeek(weekStart); }, [weekStart, loadWeek]);

  const weekEnd = useMemo(() => addDays(weekStart, 5), [weekStart]);
  const isLocked = status === 'submitted';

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
      const lt = (meta?.leaveTypes || []).find(x => x.value === leaveType);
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

  const dayGroups = useMemo(() => [0, 1, 2, 3, 4, 5].map(d => ({ day: d, rows: rows.filter(r => r.day === d) })), [rows]);
  const activeRows = useMemo(() => rows.filter(r => (r.kind === 'leave' ? !!r.leaveType : (r.projectId && r.hours))), [rows]);

  const totals = useMemo(() => {
    const byDay = {};
    const byProject = {};
    let week = 0;
    for (const r of activeRows) {
      const h = Number(r.hours) || 0;
      week += h;
      byDay[r.day] = (byDay[r.day] || 0) + h;
      const label = r.kind === 'leave'
        ? (meta?.leaveTypes?.find(x => x.value === r.leaveType)?.label || 'Leave')
        : (meta?.projects.find(p => String(p.projectId) === String(r.projectId))?.projectName || '—');
      byProject[label] = (byProject[label] || 0) + h;
    }
    return { week, byDay, byProject };
  }, [activeRows, meta]);

  const buildPayload = () => ({
    employeeName: employeeName.trim(),
    deptId: deptId ? parseInt(deptId, 10) : null,
    weekStartDate: weekStart,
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

  const validateBeforeSave = (submitFinal) => {
    if (!employeeName.trim()) return 'Please enter your name.';
    if (!deptId) return 'Please select a department.';
    if (activeRows.length === 0) return 'Add at least one entry with a project and time spent.';
    for (const r of activeRows) {
      if (r.kind === 'work' && !r.taskDescription.trim()) return 'Every project entry needs an activity selected (or described, under "Other").';
    }
    // Daily total must be 8-10h (inclusive) to SUBMIT — a draft can stay partial.
    if (submitFinal) {
      const byDay = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      for (const r of activeRows) byDay[r.day] = (byDay[r.day] || 0) + (Number(r.hours) || 0);
      const badDays = [0, 1, 2, 3, 4, 5].filter(d => (byDay[d] || 0) < 8 || (byDay[d] || 0) > 10);
      if (badDays.length) return `Every day must total between 8 and 10 hours before submitting — ${badDays.map(d => `${fmtDayHeading(weekStart, d)}: ${byDay[d] || 0}h`).join('; ')}.`;
    }
    return '';
  };

  const doSave = async (submitFinal) => {
    const v = validateBeforeSave(submitFinal);
    if (v) { setError(v); setNotice(''); return; }
    setError(''); setNotice('');
    setSaving(submitFinal ? 'submit' : 'draft');
    try {
      const result = submitFinal ? await timesheetApi.submit(buildPayload()) : await timesheetApi.saveDraft(buildPayload());
      setStatus(result.status);
      setSubmittedAt(result.submittedAt);
      setNotice(submitFinal ? 'Weekly timesheet submitted.' : 'Saved as draft.');
      try { localStorage.setItem(LAST_DEPT_KEY, deptId); } catch { /* storage blocked — just don't remember */ }
      loadHistory();
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to save this timesheet.'));
    } finally {
      setSaving(false);
    }
  };

  if (metaError) return <div style={{ padding: 24, color: theme.colors.danger, fontSize: 13 }}>{metaError}</div>;
  if (!meta) return <div style={{ padding: 24, color: theme.colors.ash, fontSize: 13 }}>Loading…</div>;

  return (
    <div style={{ height: '100%', overflowY: 'auto', padding: '22px 26px', background: theme.colors.greige }}>
      {/* Week + total hours — kept at the very top for visibility. */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14, marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Btn as="button" type="button" onClick={() => setWeekStart(ws => weekStartIso(addDays(ws, -7)))}
            style={{ background: theme.colors.white, border: `1px solid ${theme.colors.border}`, padding: '6px 8px', display: 'flex' }}>
            <ChevronLeft size={14} />
          </Btn>
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontFamily: theme.font.display, fontSize: 16, fontWeight: 800, color: theme.colors.onyx }}>{fmtRange(weekStart, weekEnd)}</div>
            <input type="date" value={weekStart} onChange={e => setWeekStart(weekStartIso(e.target.value))}
              style={{ ...input(theme, { padding: '3px 6px', fontSize: 10.5 }), width: 130 }} />
          </div>
          <Btn as="button" type="button" onClick={() => setWeekStart(ws => weekStartIso(addDays(ws, 7)))}
            style={{ background: theme.colors.white, border: `1px solid ${theme.colors.border}`, padding: '6px 8px', display: 'flex' }}>
            <ChevronRight size={14} />
          </Btn>
          {status && <StatusPill status={status} theme={theme} />}
        </div>
        <div style={{ background: theme.colors.white, border: `1px solid ${theme.colors.border}`, borderRadius: theme.radius.sm, padding: '8px 16px' }}>
          <div style={{ fontSize: 10, color: theme.colors.ash, textTransform: 'uppercase', letterSpacing: '.04em', fontWeight: 700 }}>Total this week</div>
          <div style={{ fontFamily: theme.font.display, fontSize: 18, fontWeight: 800, color: theme.colors.onyx }}>{totals.week}/48</div>
        </div>
      </div>

      {/* Employee details */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'flex-end', marginBottom: 18 }}>
        <div style={{ minWidth: 200 }}>
          <div style={{ fontSize: 10.5, color: theme.colors.ash, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 5 }}>Employee Name</div>
          <input value={employeeName} onChange={e => setEmployeeName(e.target.value)} placeholder="Your full name" disabled={isLocked} style={input(theme)} list="ts-employee-names" />
          <datalist id="ts-employee-names">
            {(meta.employeeNames || []).map(n => <option key={n} value={n} />)}
          </datalist>
        </div>
        <div style={{ minWidth: 180 }}>
          <div style={{ fontSize: 10.5, color: theme.colors.ash, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 5 }}>Department</div>
          <select value={deptId} onChange={e => setDeptId(e.target.value)} disabled={isLocked} style={input(theme)}>
            <option value="">Select…</option>
            {meta.departments.map(d => <option key={d.deptId} value={d.deptId}>{d.deptName}</option>)}
          </select>
        </div>
      </div>

      {isLocked && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: `${theme.colors.success}14`, border: `1px solid ${theme.colors.success}44`, borderRadius: theme.radius.sm, padding: '8px 12px', marginBottom: 14, fontSize: 12, color: theme.colors.success }}>
          <CheckCircle2 size={15} />
          Submitted{submittedAt ? ` on ${new Date(submittedAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''} — this week is locked from further edits.
        </div>
      )}

      {loading ? (
        <div style={{ color: theme.colors.ash, fontSize: 13, padding: 20 }}>Loading week…</div>
      ) : (
        <>
          {/* Entries — one card per day, date fixed (not a picker); multiple
              projects on the same day go in that day's own card instead of
              reassigning a row to a different day. */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, marginBottom: 18 }}>
            {dayGroups.map(({ day, rows: dayRows }) => {
              const hasFullDayLeave = dayRows.some(r => r.kind === 'leave' && Number(r.hours) >= 8);
              return (
              <div key={day} style={{ background: theme.colors.white, border: `1px solid ${theme.colors.border}`, borderRadius: theme.radius.lg, padding: '16px 18px 14px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: theme.colors.onyx }}>
                    {fmtDayHeading(weekStart, day)}
                  </div>
                  <div style={{ fontSize: 11.5, fontWeight: 700, color: (totals.byDay[day] || 0) > 10 ? theme.colors.danger : (totals.byDay[day] || 0) >= 8 ? theme.colors.success : theme.colors.ash }}>
                    {fmtDayTotal(totals.byDay[day] || 0)}
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {dayRows.map(r => {
                    const dayHasOtherActiveRow = dayRows.some(x => x.localId !== r.localId && (x.kind === 'leave' ? !!x.leaveType : (x.projectId && x.hours)));
                    const leaveOptions = dayHasOtherActiveRow ? [] : (meta.leaveTypes || []);
                    return (
                    <div key={r.localId} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                      <div style={{ flex: '2 1 200px' }}>
                        <select value={r.kind === 'leave' ? `leave:${r.leaveType}` : r.projectId} disabled={isLocked} onChange={e => handleKindChange(r, e.target.value)} style={input(theme)}>
                          <option value="">Select project…</option>
                          {leaveOptions.length > 0 && (
                            <optgroup label="Leave / Holiday">
                              {leaveOptions.map(lt => <option key={lt.value} value={`leave:${lt.value}`}>{lt.label} ({lt.hours}h)</option>)}
                            </optgroup>
                          )}
                          <optgroup label="Projects">
                            {meta.projects.map(p => <option key={p.projectId} value={p.projectId}>{p.projectName}</option>)}
                          </optgroup>
                        </select>
                      </div>
                      {r.kind === 'leave' ? (
                        <div style={{ flex: '4 1 300px', minHeight: 38, display: 'flex', alignItems: 'center', fontSize: 12.5, color: theme.colors.ash }}>
                          {fmtHoursLabel(Number(r.hours) || 0)} — no activity needed for a leave/holiday entry.
                        </div>
                      ) : (
                        <>
                          <div style={{ flex: '3 1 240px' }}>
                            <select value={r.activityChoice} disabled={isLocked} onChange={e => handleActivityChange(r, e.target.value)} style={input(theme)}>
                              <option value="">What did you work on…</option>
                              {meta.standardActivities.map(a => <option key={a} value={a}>{a}</option>)}
                              <option value={OTHER_ACTIVITY}>Other</option>
                            </select>
                            {r.activityChoice === OTHER_ACTIVITY && (
                              <textarea value={r.taskDescription} disabled={isLocked} onChange={e => updateRow(r.localId, { taskDescription: e.target.value })} placeholder="Describe the activity" rows={3} style={input(theme, { marginTop: 8, resize: 'vertical', minHeight: 70, fontFamily: 'inherit' })} />
                            )}
                          </div>
                          <div style={{ flex: '1 1 150px' }}>
                            <select value={r.hours} disabled={isLocked} onChange={e => updateRow(r.localId, { hours: e.target.value })} style={input(theme)}>
                              <option value="">Time spent…</option>
                              {meta.hourOptions.map(h => <option key={h} value={h}>{fmtHoursLabel(h)}</option>)}
                            </select>
                          </div>
                        </>
                      )}
                      {!isLocked && (
                        <button type="button" onClick={() => deleteRow(r.localId)} title="Delete this entry"
                          style={{ background: 'none', border: 'none', cursor: 'pointer', color: theme.colors.ash, padding: '7px 4px', display: 'flex', alignItems: 'center' }}>
                          <Trash2 size={15} />
                        </button>
                      )}
                    </div>
                    );
                  })}
                </div>
                {!isLocked && hasFullDayLeave && (
                  <div style={{ fontSize: 11.5, color: theme.colors.ash, marginTop: 12 }}>
                    This day is a full day off — no project entries can be added.
                  </div>
                )}
                {!isLocked && !hasFullDayLeave && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 12 }}>
                    <BtnGhost type="button" onClick={() => addRowForDay(day)} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, padding: '6px 12px' }}>
                      <Plus size={13} /> Add another project for this day
                    </BtnGhost>
                    <select value="" onChange={e => { if (e.target.value !== '') copyDayTo(day, Number(e.target.value)); }}
                      style={{ ...input(theme, { width: 'auto', fontSize: 11, padding: '6px 10px' }) }}>
                      <option value="">
                        Copy this day to…
                      </option>
                      {[0, 1, 2, 3, 4, 5].filter(d => d !== day).map(d => <option key={d} value={d}>{fmtDayHeading(weekStart, d)}</option>)}
                    </select>
                  </div>
                )}
              </div>
              );
            })}
          </div>

          {/* Totals */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, marginBottom: 18 }}>
            <div style={{ background: theme.colors.white, border: `1px solid ${theme.colors.border}`, borderRadius: theme.radius.sm, padding: '10px 16px', flex: 1, minWidth: 220 }}>
              <div style={{ fontSize: 10, color: theme.colors.ash, textTransform: 'uppercase', letterSpacing: '.04em', fontWeight: 700, marginBottom: 4 }}>By day</div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 11.5, color: theme.colors.onyx }}>
                {DAY_LABELS.map((d, i) => <span key={d}>{d.slice(0, 3)}: <strong>{totals.byDay[i] || 0}h</strong></span>)}
              </div>
            </div>
            <div style={{ background: theme.colors.white, border: `1px solid ${theme.colors.border}`, borderRadius: theme.radius.sm, padding: '10px 16px', flex: 1, minWidth: 220 }}>
              <div style={{ fontSize: 10, color: theme.colors.ash, textTransform: 'uppercase', letterSpacing: '.04em', fontWeight: 700, marginBottom: 4 }}>By project</div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 11.5, color: theme.colors.onyx }}>
                {Object.keys(totals.byProject).length === 0
                  ? <span style={{ color: theme.colors.ashLight }}>No entries yet</span>
                  : Object.entries(totals.byProject).map(([name, h]) => <span key={name}>{name}: <strong>{h}h</strong></span>)}
              </div>
            </div>
          </div>

          {error && <div style={{ color: theme.colors.danger, fontSize: 12.5, marginBottom: 10 }}>{error}</div>}
          {notice && <div style={{ color: theme.colors.success, fontSize: 12.5, marginBottom: 10 }}>{notice}</div>}

          {!isLocked && (
            <div style={{ display: 'flex', gap: 10, marginBottom: 28 }}>
              <BtnGhost type="button" disabled={!!saving} onClick={() => doSave(false)}>{saving === 'draft' ? 'Saving…' : 'Save as Draft'}</BtnGhost>
              <BtnPrimary type="button" disabled={!!saving} onClick={() => doSave(true)}>{saving === 'submit' ? 'Submitting…' : 'Submit Weekly Timesheet'}</BtnPrimary>
            </div>
          )}
        </>
      )}

      {/* History */}
      <div style={{ fontSize: 11, fontWeight: 700, color: theme.colors.ash, textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 10 }}>
        Your past weeks
      </div>
      {historyLoading ? (
        <div style={{ color: theme.colors.ash, fontSize: 12.5 }}>Loading…</div>
      ) : history.length === 0 ? (
        <Empty style={{ padding: '30px 20px' }}>No timesheets saved yet.</Empty>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {history.map(h => (
            <button key={h.timesheetId} type="button" onClick={() => setWeekStart(h.weekStartDate)}
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, textAlign: 'left',
                background: theme.colors.white, border: `1px solid ${h.weekStartDate === weekStart ? theme.colors.espresso : theme.colors.border}`,
                borderRadius: theme.radius.sm, padding: '9px 14px', cursor: 'pointer', fontFamily: 'inherit',
              }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: theme.colors.onyx }}>{fmtRange(h.weekStartDate, h.weekEndDate)}</span>
              <span style={{ fontSize: 12, color: theme.colors.ash }}>{h.totalHours}h</span>
              <StatusPill status={h.status} theme={theme} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
