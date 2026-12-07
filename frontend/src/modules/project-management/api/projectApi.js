import axiosInstance from '../../messages/api/axiosInstance';

const BASE = '/api/projects';

export const projectApi = {
  // No args → full unbounded array (unchanged, used by Dashboard/AdminDashboard
  // for aggregate stats across ALL of a user's projects). Passing
  // {page, pageSize, search} opts into paginated mode instead, returning
  // {items, total, page, pageSize} — see projectService.listProjects.
  list:              (params)        => axiosInstance.get(BASE, { params }).then(r => r.data),
  get:               (id)            => axiosInstance.get(`${BASE}/${id}`).then(r => r.data),
  create:            (body)          => axiosInstance.post(BASE, body).then(r => r.data),
  update:            (id, body)      => axiosInstance.patch(`${BASE}/${id}`, body).then(r => r.data),
  delete:            (id)            => axiosInstance.delete(`${BASE}/${id}`).then(r => r.data),
  reactivate:        (id)            => axiosInstance.post(`${BASE}/${id}/reactivate`).then(r => r.data),
  getAudit:          (id)            => axiosInstance.get(`${BASE}/${id}/audit`).then(r => r.data),
  // Real per-task completion timestamps (from the status audit trail),
  // keyed by taskId — used by Analytics to bucket completions by when a
  // task actually finished instead of its due date.
  getTaskCompletions: (id)           => axiosInstance.get(`${BASE}/${id}/task-completions`).then(r => r.data),
  getPhases:         (id)            => axiosInstance.get(`${BASE}/${id}/phases`).then(r => r.data),
  // Superadmin only: hide / unhide and/or mark healthy / clear it, on many projects. change = { hidden?, healthy? }
  setFlags:          (projectIds, change) => axiosInstance.patch(`${BASE}/flags`, { projectIds, ...change }).then(r => r.data),
  createPhase:       (id, body)      => axiosInstance.post(`${BASE}/${id}/phases`, body).then(r => r.data),
  // Flat member list (used internally by ProjectDetailPage header/sidebar)
  getMembers:        (id)            => axiosInstance.get(`${BASE}/${id}/members`).then(r => r.data),
  // Hierarchical member list (Members tab — project → phase → activity, deduplicated,
  // now includes each member's actual phaseRole / activityRole, not just names)
  getMembersHierarchy: (id)          => axiosInstance.get(`${BASE}/${id}/members/hierarchy`).then(r => r.data),
  addMember:         (id, body)      => axiosInstance.post(`${BASE}/${id}/members`, body).then(r => r.data),
  updateMember:      (id, uid, body) => axiosInstance.patch(`${BASE}/${id}/members/${uid}`, body).then(r => r.data),
  removeMember:      (id, uid)       => axiosInstance.delete(`${BASE}/${id}/members/${uid}`).then(r => r.data),
  // "+ Add Insight" catalog (Analytics tab) — catalog is the fixed list of
  // available widget types; getInsights is which ones THIS project has
  // turned on; getInsightsData computes all of those widgets' data in one
  // round trip instead of one request per widget.
  getInsightCatalog: ()               => axiosInstance.get(`${BASE}/insights/catalog`).then(r => r.data),
  getInsights:       (id)             => axiosInstance.get(`${BASE}/${id}/insights`).then(r => r.data),
  getInsightsData:   (id)             => axiosInstance.get(`${BASE}/${id}/insights/data`).then(r => r.data),
  addInsight:        (id, insightType) => axiosInstance.post(`${BASE}/${id}/insights`, { insightType }).then(r => r.data),
  removeInsight:     (id, insightType) => axiosInstance.delete(`${BASE}/${id}/insights/${insightType}`).then(r => r.data),
};

export const phaseApi = {
  getActivities:  (phaseId)         => axiosInstance.get(`/api/phases/${phaseId}/activities`).then(r => r.data),
  createActivity: (phaseId, body)   => axiosInstance.post(`/api/phases/${phaseId}/activities`, body).then(r => r.data),
  update:         (id, body)        => axiosInstance.patch(`/api/phases/${id}`, body).then(r => r.data),
  delete:         (id)              => axiosInstance.delete(`/api/phases/${id}`).then(r => r.data),
  reactivate:     (id)              => axiosInstance.patch(`/api/phases/${id}/reactivate`).then(r => r.data),
  // Permanent delete — only succeeds once already deactivated and empty of
  // live Activities (see phaseService.hardDeletePhase).
  hardDelete:     (id)              => axiosInstance.delete(`/api/phases/${id}/hard`).then(r => r.data),
  addDep:         (id, dependsOnId) => axiosInstance.post(`/api/phases/${id}/dependencies`, { dependsOnId }).then(r => r.data),
  removeDep:      (id, depId)       => axiosInstance.delete(`/api/phases/${id}/dependencies/${depId}`).then(r => r.data),
  reorder:        (id, direction)   => axiosInstance.patch(`/api/phases/${id}/reorder`, { direction }).then(r => r.data),
  // Phase members — role: 'Manager' | 'Employee' | 'Viewer'
  getMembers:     (id)              => axiosInstance.get(`/api/phases/${id}/members`).then(r => r.data),
  addMember:      (id, userId, role = 'Employee') => axiosInstance.post(`/api/phases/${id}/members`, { userId, role }).then(r => r.data),
  updateMemberRole: (id, uid, role) => axiosInstance.patch(`/api/phases/${id}/members/${uid}`, { role }).then(r => r.data),
  removeMember:   (id, uid)         => axiosInstance.delete(`/api/phases/${id}/members/${uid}`).then(r => r.data),
  // Real status-over-time — Timeline segmented bars
  getStatusHistory: (id)            => axiosInstance.get(`/api/phases/${id}/status-history`).then(r => r.data),
};

export const activityApi = {
  // Task CRUD nested under activity
  getTasks:       (actId)           => axiosInstance.get(`/api/activities/${actId}/tasks`).then(r => r.data),
  createTask:     (actId, body)     => axiosInstance.post(`/api/activities/${actId}/tasks`, body).then(r => r.data),
  // Activity CRUD
  update:         (id, body)        => axiosInstance.patch(`/api/activities/${id}`, body).then(r => r.data),
  delete:         (id)              => axiosInstance.delete(`/api/activities/${id}`).then(r => r.data),
  reactivate:     (id)              => axiosInstance.patch(`/api/activities/${id}/reactivate`).then(r => r.data),
  // Permanent delete — only succeeds once already deactivated and empty of
  // live Tasks (see activityService.hardDeleteActivity).
  hardDelete:     (id)              => axiosInstance.delete(`/api/activities/${id}/hard`).then(r => r.data),
  addDep:         (id, dependsOnId) => axiosInstance.post(`/api/activities/${id}/dependencies`, { dependsOnId }).then(r => r.data),
  removeDep:      (id, depId)       => axiosInstance.delete(`/api/activities/${id}/dependencies/${depId}`).then(r => r.data),
  // Activity members — role: 'Manager' | 'Employee' | 'Viewer'
  getMembers:     (id)              => axiosInstance.get(`/api/activities/${id}/members`).then(r => r.data),
  addMember:      (id, userId, role = 'Employee') => axiosInstance.post(`/api/activities/${id}/members`, { userId, role }).then(r => r.data),
  updateMemberRole: (id, uid, role) => axiosInstance.patch(`/api/activities/${id}/members/${uid}`, { role }).then(r => r.data),
  removeMember:   (id, uid)         => axiosInstance.delete(`/api/activities/${id}/members/${uid}`).then(r => r.data),
  // Activity group chat — returns { conversationId }, auto-creating the thread if needed
  getChat:        (id)              => axiosInstance.get(`/api/activities/${id}/chat`).then(r => r.data),
  // Real status-over-time — Timeline segmented bars
  getStatusHistory: (id)            => axiosInstance.get(`/api/activities/${id}/status-history`).then(r => r.data),
};

export const taskApi = {
  update:       (id, body)      => axiosInstance.patch(`/api/tasks/${id}`, body).then(r => r.data),
  updateStatus: (id, status)    => axiosInstance.patch(`/api/tasks/${id}/status`, { status }).then(r => r.data),
  delete:       (id)            => axiosInstance.delete(`/api/tasks/${id}`).then(r => r.data),
  reactivate:   (id)            => axiosInstance.patch(`/api/tasks/${id}/reactivate`).then(r => r.data),
  // Permanent delete — only succeeds once already deactivated (see
  // taskService.hardDeleteTask).
  hardDelete:   (id)            => axiosInstance.delete(`/api/tasks/${id}/hard`).then(r => r.data),
  addDep:       (id, dependsOnId) => axiosInstance.post(`/api/tasks/${id}/dependencies`, { dependsOnId }).then(r => r.data),
  removeDep:    (id, depId)     => axiosInstance.delete(`/api/tasks/${id}/dependencies/${depId}`).then(r => r.data),
  // Assignment requests (replaces old direct addAssignee)
  sendRequest:   (id, userId)   => axiosInstance.post(`/api/tasks/${id}/requests`, { userId }).then(r => r.data),
  removeRequest: (id, uid)      => axiosInstance.delete(`/api/tasks/${id}/requests/${uid}`).then(r => r.data),
  // Optional proof of completion — files attached to a task. list -> { proofs, canAdd }
  listProofs:   (id)            => axiosInstance.get(`/api/tasks/${id}/proofs`).then(r => r.data),
  addProofs:    (id, files, note) => {
    const form = new FormData();
    files.forEach(f => form.append('files', f));
    if (note) form.append('note', note);
    return axiosInstance.post(`/api/tasks/${id}/proofs`, form, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data);
  },
  removeProof:  (id, proofId)   => axiosInstance.delete(`/api/tasks/${id}/proofs/${proofId}`).then(r => r.data),
  downloadProof: async (id, proof) => saveBlob(`/api/tasks/${id}/proofs/${proof.proofId}`, proof.originalName),
  // Task Shared/CC chat — returns { conversationId }, auto-creating the thread if needed
  getChat:       (id)           => axiosInstance.get(`/api/tasks/${id}/chat`).then(r => r.data),
  // Real status-over-time — Timeline segmented bars
  getStatusHistory: (id)        => axiosInstance.get(`/api/tasks/${id}/status-history`).then(r => r.data),
  // Dashboard data — no project context needed
  getMyActiveTasks: ()          => axiosInstance.get('/api/tasks/my-active-tasks').then(r => r.data),
  getMyRecentAudit: ()          => axiosInstance.get('/api/tasks/my-recent-audit').then(r => r.data),
  // Admin dashboard — org-wide, not scoped to any project (admin-only, 403 otherwise)
  getAdminRecentAudit:    ()    => axiosInstance.get('/api/tasks/admin-recent-audit').then(r => r.data),
  getAdminOverdueBlocked: ()    => axiosInstance.get('/api/tasks/admin-overdue-blocked').then(r => r.data),
  // Member dashboard — overdue/blocked tasks across every project I'm in (not just tasks assigned to me)
  getMyProjectsOverdueBlocked: () => axiosInstance.get('/api/tasks/my-projects-overdue-blocked').then(r => r.data),
};

// Assignment request management — called from the current user's perspective
// (will be consumed by the Dashboard module when it is connected)
export const requestApi = {
  // Get all pending/responded requests for the current user
  getMyRequests:   ()            => axiosInstance.get('/api/tasks/my-requests').then(r => r.data),
  // Respond to a specific request
  accept:          (requestId)   => axiosInstance.post(`/api/tasks/requests/${requestId}/accept`).then(r => r.data),
  decline:         (requestId)   => axiosInstance.post(`/api/tasks/requests/${requestId}/decline`).then(r => r.data),
};

// Project templates — admin-curated skeleton structures (Phase → Activity →
// Task) users can instantiate into a real project. Read routes are open to
// any logged-in user; write routes (create/update/delete template or its
// phases/activities/tasks) are admin-only server-side.
export const templateApi = {
  list:               ()                => axiosInstance.get('/api/templates').then(r => r.data),
  get:                (id)               => axiosInstance.get(`/api/templates/${id}`).then(r => r.data),
  create:             (body)             => axiosInstance.post('/api/templates', body).then(r => r.data),
  update:             (id, body)         => axiosInstance.patch(`/api/templates/${id}`, body).then(r => r.data),
  delete:             (id)               => axiosInstance.delete(`/api/templates/${id}`).then(r => r.data),
  // Creates a real project from a template — body is the same
  // {name, description, plannedStart, plannedEnd, deptId} projectApi.create
  // takes; the caller becomes the new project's Manager.
  instantiate:        (id, body)         => axiosInstance.post(`/api/templates/${id}/instantiate`, body).then(r => r.data),
  addPhase:           (templateId, body) => axiosInstance.post(`/api/templates/${templateId}/phases`, body).then(r => r.data),
  updatePhase:        (phaseId, body)    => axiosInstance.patch(`/api/templates/phases/${phaseId}`, body).then(r => r.data),
  removePhase:        (phaseId)          => axiosInstance.delete(`/api/templates/phases/${phaseId}`).then(r => r.data),
  addActivity:        (phaseId, body)    => axiosInstance.post(`/api/templates/phases/${phaseId}/activities`, body).then(r => r.data),
  updateActivity:     (activityId, body) => axiosInstance.patch(`/api/templates/activities/${activityId}`, body).then(r => r.data),
  removeActivity:     (activityId)       => axiosInstance.delete(`/api/templates/activities/${activityId}`).then(r => r.data),
  addTask:            (activityId, body) => axiosInstance.post(`/api/templates/activities/${activityId}/tasks`, body).then(r => r.data),
  updateTask:         (taskId, body)     => axiosInstance.patch(`/api/templates/tasks/${taskId}`, body).then(r => r.data),
  removeTask:         (taskId)           => axiosInstance.delete(`/api/templates/tasks/${taskId}`).then(r => r.data),
};

// Project groups — folder-style grouping of projects on the home page.
// Shared org-wide; assignment requires Manager-on-project, rename/delete
// requires group creator or admin (enforced server-side).
export const projectGroupApi = {
  list:           ()                 => axiosInstance.get('/api/project-groups').then(r => r.data),
  create:         (name, projectIds) => axiosInstance.post('/api/project-groups', { name, projectIds }).then(r => r.data),
  rename:         (id, name)         => axiosInstance.patch(`/api/project-groups/${id}`, { name }).then(r => r.data),
  delete:         (id)               => axiosInstance.delete(`/api/project-groups/${id}`).then(r => r.data),
  // Move one project into a group (groupId) or out of it (null)
  setProjectGroup:(projectId, groupId) => axiosInstance.patch(`/api/project-groups/project/${projectId}`, { groupId }).then(r => r.data),
};

// Project "Report" chat + DPR. The report is a reused messaging conversation;
// `get` returns { conversationId, groupId, members, canManage } (and lazily
// creates the conversation on first open). Membership is admin-curated.
export const reportApi = {
  get:          (projectId)         => axiosInstance.get(`/api/projects/${projectId}/report`).then(r => r.data),
  listMembers:  (projectId)         => axiosInstance.get(`/api/projects/${projectId}/report/members`).then(r => r.data),
  addMember:    (projectId, userId) => axiosInstance.post(`/api/projects/${projectId}/report/members`, { userId }).then(r => r.data),
  removeMember: (projectId, uid)    => axiosInstance.delete(`/api/projects/${projectId}/report/members/${uid}`).then(r => r.data),
  // DPR — every project report the caller can see (admin = all, else their own).
  listDpr:      ()                  => axiosInstance.get('/api/dpr/projects').then(r => r.data),
};

// Date-change approval requests — once a Project/Phase/Activity/Task date is
// set, changing it directly is blocked (409 { code: 'DATE_LOCKED' }); this is
// how a requester asks a chosen approver (admin or project member) to apply
// the change instead.
export const dateChangeRequestApi = {
  create:       (body)                => axiosInstance.post('/api/date-requests', body).then(r => r.data),
  // projectId omitted → global (a designated approver's own cross-project view).
  listPending:  (projectId)           => axiosInstance.get('/api/date-requests/pending', { params: { projectId } }).then(r => r.data),
  listMine:     (projectId)           => axiosInstance.get('/api/date-requests/mine', { params: { projectId } }).then(r => r.data),
  // Every request ever addressed to the caller as approver (any status) —
  // the "who requested this and why" log.
  listHistory:  ()                    => axiosInstance.get('/api/date-requests/history').then(r => r.data),
  approve:      (requestId, note)     => axiosInstance.post(`/api/date-requests/${requestId}/approve`, { note }).then(r => r.data),
  reject:       (requestId, note)     => axiosInstance.post(`/api/date-requests/${requestId}/reject`, { note }).then(r => r.data),
  cancel:       (requestId)           => axiosInstance.post(`/api/date-requests/${requestId}/cancel`).then(r => r.data),
  // The fixed list a requester picks from — admins + designated approvers.
  listEligible: ()                    => axiosInstance.get('/api/date-approvers/eligible').then(r => r.data),
  // Every planned-date revision in a project, keyed 'type:id'.
  projectRevisions: (projectId)       => axiosInstance.get(`/api/projects/${projectId}/date-revisions`).then(r => r.data),
};

// Admin-only: curate who can be picked as a date-change approver.
export const dateApproverApi = {
  list:   ()                 => axiosInstance.get('/api/date-approvers').then(r => r.data),
  add:    (userId)           => axiosInstance.post('/api/date-approvers', { userId }).then(r => r.data),
  remove: (userId)           => axiosInstance.delete(`/api/date-approvers/${userId}`).then(r => r.data),
};

// Project Attendance — one row per (project, member, date). checkIn is
// always today's date (server-enforced); setStatus is the Manager/admin
// override for any member on any date.
export const attendanceApi = {
  getForDate:    (projectId, date)               => axiosInstance.get(`/api/projects/${projectId}/attendance`, { params: { date } }).then(r => r.data),
  getSummary:    (projectId, month)              => axiosInstance.get(`/api/projects/${projectId}/attendance/summary`, { params: { month } }).then(r => r.data),
  checkIn:       (projectId, body)               => axiosInstance.post(`/api/projects/${projectId}/attendance/checkin`, body).then(r => r.data),
  setStatus:     (projectId, userId, body)       => axiosInstance.put(`/api/projects/${projectId}/attendance/${userId}`, body).then(r => r.data),
};

// Meeting/session-based Attendance — the current Attendance tab. Every
// attendance record belongs to a specific meeting (title + date), so
// multiple meetings can exist on the same date. Supersedes attendanceApi
// above in the UI (that one is left in place, untouched, for any existing
// integration/data — just no longer called from AttendancePanel).
export const meetingAttendanceApi = {
  list:            (projectId, params)            => axiosInstance.get(`${BASE}/${projectId}/meetings`, { params }).then(r => r.data),
  create:          (projectId, body)               => axiosInstance.post(`${BASE}/${projectId}/meetings`, body).then(r => r.data),
  get:             (projectId, meetingId)          => axiosInstance.get(`${BASE}/${projectId}/meetings/${meetingId}`).then(r => r.data),
  update:          (projectId, meetingId, body)    => axiosInstance.patch(`${BASE}/${projectId}/meetings/${meetingId}`, body).then(r => r.data),
  updateMembers:   (projectId, meetingId, memberIds) => axiosInstance.put(`${BASE}/${projectId}/meetings/${meetingId}/members`, { memberIds }).then(r => r.data),
  cancel:          (projectId, meetingId)          => axiosInstance.post(`${BASE}/${projectId}/meetings/${meetingId}/cancel`).then(r => r.data),
  // Meeting-only participants — source: 'project' | 'guest'. Never touches
  // project membership; only ever affects THIS meeting.
  addParticipant:  (projectId, meetingId, userId, source) => axiosInstance.post(`${BASE}/${projectId}/meetings/${meetingId}/participants`, { userId, source }).then(r => r.data),
  removeParticipant: (projectId, meetingId, userId) => axiosInstance.delete(`${BASE}/${projectId}/meetings/${meetingId}/participants/${userId}`).then(r => r.data),
  markAttendance:  (projectId, meetingId, userId, body) => axiosInstance.put(`${BASE}/${projectId}/meetings/${meetingId}/attendance/${userId}`, body).then(r => r.data),
  clearAttendance: (projectId, meetingId, userId)  => axiosInstance.delete(`${BASE}/${projectId}/meetings/${meetingId}/attendance/${userId}`).then(r => r.data),
  // Returns the meeting detail plus affectedUserIds (who actually changed) — pass those back to undo.
  markAllPresent:  (projectId, meetingId, userIds) => axiosInstance.post(`${BASE}/${projectId}/meetings/${meetingId}/attendance/bulk-present`, { userIds }).then(r => r.data),
  undoMarkAllPresent: (projectId, meetingId, userIds) => axiosInstance.post(`${BASE}/${projectId}/meetings/${meetingId}/attendance/bulk-present/undo`, { userIds }).then(r => r.data),
  requestChange:   (projectId, meetingId, body)    => axiosInstance.post(`${BASE}/${projectId}/meetings/${meetingId}/requests`, body).then(r => r.data),
  cancelRequest:   (projectId, requestId)          => axiosInstance.post(`${BASE}/${projectId}/meetings/requests/${requestId}/cancel`).then(r => r.data),
  approveRequest:  (projectId, requestId, note)    => axiosInstance.post(`${BASE}/${projectId}/meetings/requests/${requestId}/approve`, { note }).then(r => r.data),
  rejectRequest:   (projectId, requestId, note)    => axiosInstance.post(`${BASE}/${projectId}/meetings/requests/${requestId}/reject`, { note }).then(r => r.data),
};

// Triggers a browser Save-As for an authenticated GET that returns a file.
async function saveBlob(url, filename) {
  const r = await axiosInstance.get(url, { responseType: 'blob' });
  const objectUrl = URL.createObjectURL(r.data);
  const a = document.createElement('a');
  a.href = objectUrl; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
}

// Budget — project expenses.
export const budgetApi = {
  list:      (projectId)                  => axiosInstance.get(`${BASE}/${projectId}/expenses`).then(r => r.data),
  // body fields + invoice File[] (required on create); on update, removeFileIds drops existing invoices.
  create:    (projectId, body, files)     => axiosInstance.post(`${BASE}/${projectId}/expenses`, expenseForm(body, files), { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data),
  update:    (projectId, expenseId, body, files, removeFileIds) => axiosInstance.patch(`${BASE}/${projectId}/expenses/${expenseId}`, expenseForm({ ...body, removeFileIds: JSON.stringify(removeFileIds || []) }, files), { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data),
  remove:    (projectId, expenseId)       => axiosInstance.delete(`${BASE}/${projectId}/expenses/${expenseId}`).then(r => r.data),
  reimburse: (projectId, expenseId, reimbursed) => axiosInstance.post(`${BASE}/${projectId}/expenses/${expenseId}/reimburse`, { reimbursed }).then(r => r.data),
  bulkReimburse: (projectId, expenseIds)  => axiosInstance.post(`${BASE}/${projectId}/expenses/reimburse`, { expenseIds }).then(r => r.data),
  downloadInvoice: (projectId, expenseId, file) => saveBlob(`${BASE}/${projectId}/expenses/${expenseId}/invoices/${file.fileId}`, file.originalName),
};

function expenseForm(body, files = []) {
  const form = new FormData();
  Object.entries(body).forEach(([k, v]) => { if (v !== null && v !== undefined) form.append(k, v); });
  files.forEach(f => form.append('files', f));
  return form;
}

// Minutes of Meeting — chat-like notes + files per meeting.
export const meetingMinutesApi = {
  list:   (projectId, meetingId) => axiosInstance.get(`${BASE}/${projectId}/meetings/${meetingId}/minutes`).then(r => r.data),
  add:    (projectId, meetingId, body, files = []) => {
    const form = new FormData();
    if (body) form.append('body', body);
    files.forEach(f => form.append('files', f));
    return axiosInstance.post(`${BASE}/${projectId}/meetings/${meetingId}/minutes`, form, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data);
  },
  update: (projectId, meetingId, minuteId, body) => axiosInstance.patch(`${BASE}/${projectId}/meetings/${meetingId}/minutes/${minuteId}`, { body }).then(r => r.data),
  remove: (projectId, meetingId, minuteId) => axiosInstance.delete(`${BASE}/${projectId}/meetings/${meetingId}/minutes/${minuteId}`).then(r => r.data),
  download: (projectId, meetingId, file) => saveBlob(`${BASE}/${projectId}/meetings/${meetingId}/minutes/files/${file.fileId}/download`, file.originalName),
  // Creator only — one email with all posted minutes to every participant.
  email:  (projectId, meetingId) => axiosInstance.post(`${BASE}/${projectId}/meetings/${meetingId}/minutes/email`).then(r => r.data),
};

// User search — used by MemberManager and assignee picker
export const userApi = {
  search: (q, limit = 10) =>
    axiosInstance.get(`/api/users/search?q=${encodeURIComponent(q)}&limit=${limit}`).then(r => r.data),
};
// Excel import — fills an empty project's phases/activities/tasks from a spreadsheet.
export const importApi = {
  downloadFormat: (projectId) => saveBlob(`/api/projects/${projectId}/import/template`, 'Specula project import format.xlsx'),
  // The project as it is now, in the import format: edit it in Excel and upload it again to update the project.
  downloadCurrent: (projectId) => saveBlob(`/api/projects/${projectId}/import/current`, 'Specula project - current.xlsx'),
  // preview checks the file and writes nothing; run creates / updates. A project that already has phases is merged
  // into: update=false adds only what is new, update=true also updates the items that match by name.
  preview: (projectId, file, update = false) => postFile(`/api/projects/${projectId}/import/preview`, file, update),
  run:     (projectId, file, update = false) => postFile(`/api/projects/${projectId}/import`, file, update),
};

function postFile(url, file, update = false) {
  const form = new FormData();
  form.append('update', update ? 'true' : 'false');   // text fields before the file
  form.append('file', file);
  // A big file creates hundreds of rows one by one, which takes far longer than the app's usual 15 s request limit.
  return axiosInstance.post(url, form, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 10 * 60 * 1000 }).then(r => r.data);
}
