import { useState, useEffect } from 'react';
import { useTheme } from '@emotion/react';
import { useAuth } from '../auth/AuthContext';
import { timesheetApi } from './api/timesheetApi';
import MyTimesheetPanel from './MyTimesheetPanel';
import TimesheetDashboard from './TimesheetDashboard';

// Timesheet — Weekly Internal Team Timesheet. Same tabbed-module pattern as
// AILearningModule: everyone gets "My Timesheet" (their own hours only);
// the leadership "Dashboard" tab is restricted to the same people who can
// approve a locked project date change (admins ∪ designated date-change
// approvers — see Backend's dateChangeRequestService.isValidApprover),
// not just raw admins, so it stays exactly in sync with that permission.
export default function TimesheetModule() {
  const theme = useTheme();
  const { user } = useAuth();
  const [dashboardAllowed, setDashboardAllowed] = useState(false);
  useEffect(() => {
    timesheetApi.getDashboardAccess().then(r => setDashboardAllowed(!!r.allowed)).catch(() => setDashboardAllowed(false));
  }, []);
  const tabs = [['mine', 'My Timesheet'], ...(dashboardAllowed ? [['dashboard', 'Dashboard']] : [])];
  const [tab, setTab] = useState(() => {
    try { return sessionStorage.getItem('timesheet_tab') || 'mine'; } catch { return 'mine'; }
  });
  const choose = (t) => { setTab(t); try { sessionStorage.setItem('timesheet_tab', t); } catch { /* ignore */ } };
  const current = tabs.some(([key]) => key === tab) ? tab : 'mine';

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      {tabs.length > 1 && (
        <div style={{ display: 'flex', gap: 4, padding: '0 16px', borderBottom: `1px solid ${theme.colors.border}`, background: theme.colors.white, flexShrink: 0 }}>
          {tabs.map(([key, label]) => (
            <button key={key} type="button" onClick={() => choose(key)}
              style={{
                background: 'none', border: 'none', borderBottom: `2px solid ${current === key ? theme.colors.onyx : 'transparent'}`,
                padding: '10px 12px', fontSize: 12.5, fontWeight: current === key ? 800 : 600,
                color: current === key ? theme.colors.onyx : theme.colors.ash, cursor: 'pointer',
              }}>
              {label}
            </button>
          ))}
        </div>
      )}
      <div style={{ flex: 1, minHeight: 0 }}>
        {current === 'dashboard' ? <TimesheetDashboard /> : <MyTimesheetPanel currentUser={user} />}
      </div>
    </div>
  );
}
