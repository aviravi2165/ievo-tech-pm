import { useState } from 'react';
import { useTheme } from '@emotion/react';
import { useAuth } from '../auth/AuthContext';
import MyTimesheetPanel from './MyTimesheetPanel';
import TimesheetDashboard from './TimesheetDashboard';

// Timesheet — Weekly Internal Team Timesheet. Same tabbed-module pattern as
// AILearningModule: everyone gets "My Timesheet"; admins additionally get
// the leadership "Dashboard" tab (see ../../../Backend/src/modules/timesheet).
export default function TimesheetModule() {
  const theme = useTheme();
  const { user } = useAuth();
  const isAdmin = user?.userType === 'admin';
  const tabs = [['mine', 'My Timesheet'], ...(isAdmin ? [['dashboard', 'Dashboard']] : [])];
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
