import axios from 'axios';
import axiosInstance from '../../messages/api/axiosInstance';

// Weekly Internal Team Timesheet — see ../../../../Backend/src/modules/timesheet.

// PUBLIC calls (the open, no-login timesheet form) use plain axios — the
// shared axiosInstance attaches the login token and treats a 401 as "log
// out", neither of which applies to someone with no Specula account. Same
// split as ai-learning/api/aiStoryApi.js (publicStoryApi vs storyApi).
const PUBLIC_BASE = `${import.meta.env.VITE_API_BASE_URL || ''}/api/public/timesheet`;

export const publicTimesheetApi = {
  // { departments, projects, hourOptions }
  options: () => axios.get(`${PUBLIC_BASE}/options`).then(r => r.data),
  submit: (payload) => axios.post(PUBLIC_BASE, payload).then(r => r.data),
};

export const TIMESHEET_FORM_PATH = '/timesheet-form';
export const timesheetApi = {
  // { departments: [{deptId, deptName}], projects: [{projectId, projectName}], hourOptions: [1..8] }
  getMeta: () => axiosInstance.get('/api/timesheet/meta').then(r => r.data),

  // Caller's own timesheet (draft or submitted) for the week containing this date, or null.
  getMine: (weekStartDate) => axiosInstance.get('/api/timesheet/mine', { params: { weekStartDate } }).then(r => r.data),

  // Caller's own past weeks, newest first.
  getHistory: () => axiosInstance.get('/api/timesheet/mine/history').then(r => r.data),

  saveDraft: (payload) => axiosInstance.post('/api/timesheet/draft', payload).then(r => r.data),
  submit: (payload) => axiosInstance.post('/api/timesheet/submit', payload).then(r => r.data),

  // Leadership dashboard — restricted to admins + designated date-change
  // approvers (same group everywhere in the app). { allowed: boolean }
  getDashboardAccess: () => axiosInstance.get('/api/timesheet/dashboard/access').then(r => r.data),
  getDashboardFilters: () => axiosInstance.get('/api/timesheet/dashboard/filters').then(r => r.data),
  getDashboardSummary: (filters) => axiosInstance.get('/api/timesheet/dashboard/summary', { params: filters }).then(r => r.data),
};
