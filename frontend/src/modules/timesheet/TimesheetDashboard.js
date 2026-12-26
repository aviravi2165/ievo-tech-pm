import { useState, useEffect, useCallback, useMemo } from 'react';
import { useTheme } from '@emotion/react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { timesheetApi } from './api/timesheetApi';
import { apiErrorMessage } from '../project-management/hooks/toastStore';
import { Empty, BtnGhost } from '../project-management/styles/shared.styles';
import { fmtRange } from './utils/week';
import WeeklyTrendChart from './WeeklyTrendChart';

function input(theme, extra) {
  return {
    background: theme.colors.mid, border: `1px solid ${theme.colors.border}`,
    borderRadius: theme.radius.sm, padding: '7px 9px', fontSize: 12.5, color: theme.colors.onyx,
    outline: 'none', fontFamily: 'inherit', ...extra,
  };
}

function Tile({ theme, label, value }) {
  return (
    <div style={{ background: theme.colors.white, border: `1px solid ${theme.colors.border}`, borderRadius: theme.radius.sm, padding: '12px 18px', flex: 1, minWidth: 140 }}>
      <div style={{ fontSize: 10, color: theme.colors.ash, textTransform: 'uppercase', letterSpacing: '.04em', fontWeight: 700 }}>{label}</div>
      <div style={{ fontFamily: theme.font.display, fontSize: 22, fontWeight: 800, color: theme.colors.onyx }}>{value}</div>
    </div>
  );
}

function EmployeeTable({ theme, employees }) {
  const [open, setOpen] = useState(() => new Set());
  const toggle = (name) => setOpen(s => { const n = new Set(s); n.has(name) ? n.delete(name) : n.add(name); return n; });

  if (employees.length === 0) return <Empty style={{ padding: '30px 20px' }}>No submitted timesheets match these filters.</Empty>;
  return (
    <div style={{ background: theme.colors.white, border: `1px solid ${theme.colors.border}`, borderRadius: theme.radius.lg, overflow: 'hidden' }}>
      <div style={{ display: 'grid', gridTemplateColumns: '24px 1.4fr 1fr 110px 80px', gap: 8, padding: '9px 14px', background: theme.colors.greige, borderBottom: `1px solid ${theme.colors.border}`, fontSize: 10, fontWeight: 700, color: theme.colors.ash, textTransform: 'uppercase', letterSpacing: '.04em' }}>
        <div /><div>Employee</div><div>Department</div><div>Weeks</div><div>Total Hours</div>
      </div>
      {employees.map(e => (
        <div key={e.employeeName}>
          <div onClick={() => toggle(e.employeeName)} style={{ display: 'grid', gridTemplateColumns: '24px 1.4fr 1fr 110px 80px', gap: 8, padding: '9px 14px', borderBottom: `1px solid ${theme.colors.border}`, alignItems: 'center', cursor: 'pointer', fontSize: 12.5 }}>
            <div style={{ color: theme.colors.ash, display: 'flex' }}>{open.has(e.employeeName) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</div>
            <div style={{ fontWeight: 600, color: theme.colors.onyx }}>{e.employeeName}</div>
            <div style={{ color: theme.colors.ash }}>{e.deptName}</div>
            <div style={{ color: theme.colors.ash }}>{e.weeks.length}</div>
            <div style={{ fontWeight: 700, color: theme.colors.onyx }}>{e.totalHours}h</div>
          </div>
          {open.has(e.employeeName) && (
            <div style={{ padding: '8px 14px 12px 46px', background: theme.colors.greige, borderBottom: `1px solid ${theme.colors.border}`, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {e.weeks.map((w, i) => (
                <span key={i} style={{ fontSize: 11, color: theme.colors.ash, border: `1px solid ${theme.colors.border}`, borderRadius: 10, padding: '2px 8px', background: theme.colors.white }}>
                  {fmtRange(w.weekStartDate.slice?.(0, 10) || w.weekStartDate, w.weekEndDate.slice?.(0, 10) || w.weekEndDate)}: <strong>{w.hours}h</strong>
                </span>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function ProjectTable({ theme, projects }) {
  const [open, setOpen] = useState(() => new Set());
  const toggle = (id) => setOpen(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  if (projects.length === 0) return <Empty style={{ padding: '30px 20px' }}>No submitted timesheets match these filters.</Empty>;
  return (
    <div style={{ background: theme.colors.white, border: `1px solid ${theme.colors.border}`, borderRadius: theme.radius.lg, overflow: 'hidden' }}>
      <div style={{ display: 'grid', gridTemplateColumns: '24px 1.6fr 100px', gap: 8, padding: '9px 14px', background: theme.colors.greige, borderBottom: `1px solid ${theme.colors.border}`, fontSize: 10, fontWeight: 700, color: theme.colors.ash, textTransform: 'uppercase', letterSpacing: '.04em' }}>
        <div /><div>Project</div><div>Total Hours</div>
      </div>
      {projects.map(p => (
        <div key={p.projectId}>
          <div onClick={() => toggle(p.projectId)} style={{ display: 'grid', gridTemplateColumns: '24px 1.6fr 100px', gap: 8, padding: '9px 14px', borderBottom: `1px solid ${theme.colors.border}`, alignItems: 'center', cursor: 'pointer', fontSize: 12.5 }}>
            <div style={{ color: theme.colors.ash, display: 'flex' }}>{open.has(p.projectId) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</div>
            <div style={{ fontWeight: 600, color: theme.colors.onyx }}>{p.projectName}</div>
            <div style={{ fontWeight: 700, color: theme.colors.onyx }}>{p.totalHours}h</div>
          </div>
          {open.has(p.projectId) && (
            <div style={{ padding: '8px 14px 12px 46px', background: theme.colors.greige, borderBottom: `1px solid ${theme.colors.border}`, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {p.employees.map(e => (
                <span key={e.employeeName} style={{ fontSize: 11, color: theme.colors.ash, border: `1px solid ${theme.colors.border}`, borderRadius: 10, padding: '2px 8px', background: theme.colors.white }}>
                  {e.employeeName}: <strong>{e.hours}h</strong>
                </span>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export default function TimesheetDashboard() {
  const theme = useTheme();
  const [filterMeta, setFilterMeta] = useState(null);
  const [filters, setFilters] = useState({ employeeName: '', deptId: '', projectId: '', weekStart: '', weekEnd: '' });
  const [summary, setSummary] = useState(null);
  const [tab, setTab] = useState('employee'); // 'employee' | 'project'
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    timesheetApi.getDashboardFilters().then(meta => {
      setFilterMeta(meta);
      // Default to Process Improvement & Development, the department this
      // dashboard is opened for most — Employee then scopes to it below.
      const def = (meta.departments || []).find(d => /process improvement/i.test(d.deptName));
      if (def) setFilters(f => ({ ...f, deptId: String(def.deptId) }));
    }).catch(err => setError(apiErrorMessage(err, 'Failed to load filters.')));
  }, []);

  const load = useCallback(() => {
    setLoading(true); setError('');
    timesheetApi.getDashboardSummary(filters)
      .then(setSummary)
      .catch(err => setError(apiErrorMessage(err, 'Failed to load the dashboard.')))
      .finally(() => setLoading(false));
  }, [filters]);
  useEffect(() => { load(); }, [load]);

  const setFilter = (key, value) => setFilters(f => ({ ...f, [key]: value }));
  // Department scopes who shows up in Employee — switching it drops any
  // employee pick that no longer belongs to the new department.
  const setDept = (deptId) => setFilters(f => ({ ...f, deptId, employeeName: '' }));
  const clearFilters = () => setFilters({ employeeName: '', deptId: '', projectId: '', weekStart: '', weekEnd: '' });

  const employeeOptions = useMemo(() => {
    const pairs = (filterMeta && filterMeta.employeeDepts) || [];
    if (!filters.deptId) return (filterMeta && filterMeta.employeeNames) || [];
    const wanted = String(filters.deptId);
    return [...new Set(pairs.filter(p => String(p.deptId) === wanted).map(p => p.employeeName))].sort();
  }, [filterMeta, filters.deptId]);

  // Weekly trend — built client-side from the already-filtered submissions
  // list, so it always agrees with the filters/tiles/tables above it.
  const trendWeeks = useMemo(() => {
    if (!summary) return [];
    const set = new Set(summary.submissions.map(s => String(s.weekStartDate).slice(0, 10)));
    return [...set].sort();
  }, [summary]);

  const trendSeries = useMemo(() => {
    if (!summary) return [];
    const totalsByWeek = new Map();
    for (const s of summary.submissions) {
      const wk = String(s.weekStartDate).slice(0, 10);
      totalsByWeek.set(wk, (totalsByWeek.get(wk) || 0) + Number(s.totalHours));
    }
    return [{ values: trendWeeks.map(w => Math.round((totalsByWeek.get(w) || 0) * 100) / 100) }];
  }, [summary, trendWeeks]);

  if (!filterMeta) return <div style={{ padding: 24, color: theme.colors.ash, fontSize: 13 }}>Loading…</div>;

  return (
    <div style={{ height: '100%', overflowY: 'auto', padding: '22px 26px', background: theme.colors.greige }}>
      <div style={{ fontFamily: theme.font.display, fontSize: 18, fontWeight: 800, color: theme.colors.onyx, marginBottom: 2 }}>Timesheet Dashboard</div>
      <div style={{ fontSize: 12.5, color: theme.colors.ash, marginBottom: 18 }}>Submitted weekly timesheets only — drafts aren't counted here.</div>

      {/* Filters */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', marginBottom: 18 }}>
        <div>
          <div style={{ fontSize: 10, color: theme.colors.ash, fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>Department</div>
          <select value={filters.deptId} onChange={e => setDept(e.target.value)} style={input(theme, { width: 190 })}>
            <option value="">Any</option>
            {filterMeta.departments.map(d => <option key={d.deptId} value={d.deptId}>{d.deptName}</option>)}
          </select>
        </div>
        <div>
          <div style={{ fontSize: 10, color: theme.colors.ash, fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>Employee</div>
          <input list="ts-employee-names" value={filters.employeeName} onChange={e => setFilter('employeeName', e.target.value)} placeholder="Any" style={input(theme, { width: 160 })} />
          <datalist id="ts-employee-names">{employeeOptions.map(n => <option key={n} value={n} />)}</datalist>
        </div>
        <div>
          <div style={{ fontSize: 10, color: theme.colors.ash, fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>Project</div>
          <select value={filters.projectId} onChange={e => setFilter('projectId', e.target.value)} style={input(theme, { width: 170 })}>
            <option value="">Any</option>
            {filterMeta.projects.map(p => <option key={p.projectId} value={p.projectId}>{p.projectName}</option>)}
          </select>
        </div>
        <div>
          <div style={{ fontSize: 10, color: theme.colors.ash, fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>Week from</div>
          <input type="date" value={filters.weekStart} onChange={e => setFilter('weekStart', e.target.value)} style={input(theme)} />
        </div>
        <div>
          <div style={{ fontSize: 10, color: theme.colors.ash, fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>Week to</div>
          <input type="date" value={filters.weekEnd} onChange={e => setFilter('weekEnd', e.target.value)} style={input(theme)} />
        </div>
        <BtnGhost type="button" onClick={clearFilters}>Clear</BtnGhost>
      </div>

      {error && <div style={{ color: theme.colors.danger, fontSize: 12.5, marginBottom: 12 }}>{error}</div>}

      {loading || !summary ? (
        <div style={{ color: theme.colors.ash, fontSize: 13 }}>Loading…</div>
      ) : (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 20 }}>
            <Tile theme={theme} label="Total Hours" value={`${summary.totalHours}h`} />
            <Tile theme={theme} label="Submitted Weeks" value={summary.weekCount} />
            <Tile theme={theme} label="Employees" value={summary.employeeSummary.length} />
            <Tile theme={theme} label="Projects" value={summary.projectSummary.length} />
          </div>

          <div style={{ background: theme.colors.white, border: `1px solid ${theme.colors.border}`, borderRadius: theme.radius.lg, padding: '16px 18px 10px', marginBottom: 20 }}>
            <div style={{ fontSize: 13.5, fontWeight: 800, color: theme.colors.onyx, marginBottom: 10 }}>Weekly Hours Trend</div>
            <WeeklyTrendChart theme={theme} weeks={trendWeeks} series={trendSeries} />
          </div>

          <div style={{ display: 'flex', gap: 4, marginBottom: 12, borderBottom: `1px solid ${theme.colors.border}` }}>
            {[['employee', 'Employee-wise'], ['project', 'Project-wise']].map(([key, label]) => (
              <button key={key} type="button" onClick={() => setTab(key)}
                style={{
                  background: 'none', border: 'none', borderBottom: `2px solid ${tab === key ? theme.colors.onyx : 'transparent'}`,
                  padding: '8px 10px', fontSize: 12.5, fontWeight: tab === key ? 800 : 600,
                  color: tab === key ? theme.colors.onyx : theme.colors.ash, cursor: 'pointer',
                }}>
                {label}
              </button>
            ))}
          </div>

          {tab === 'employee'
            ? <EmployeeTable theme={theme} employees={summary.employeeSummary} />
            : <ProjectTable theme={theme} projects={summary.projectSummary} />}
        </>
      )}
    </div>
  );
}
