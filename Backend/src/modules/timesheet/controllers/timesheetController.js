'use strict';

const svc = require('../services/timesheetService');
const { isValidApprover } = require('../../project-management/services/dateChangeRequestService');

const getMeta = async (req, res, next) => {
  try { res.json(await svc.getFormMeta()); } catch (e) { next(e); }
};

// ── Public (no login) ──
const publicFormOptions = async (req, res, next) => {
  try { res.json(await svc.getFormMeta()); } catch (e) { next(e); }
};

const publicSubmit = async (req, res, next) => {
  try {
    // Honeypot: a hidden "website" field real people never see/fill. A bot
    // that fills it gets a normal-looking success and nothing is saved —
    // same pattern as the public "Share your AI story" form.
    if (req.body?.website) return res.status(201).json({ submitted: true });
    res.status(201).json(await svc.submitPublicWeek(req.body));
  } catch (e) { next(e); }
};

const getMine = async (req, res, next) => {
  try {
    const weekStartDate = req.query.weekStartDate;
    if (!weekStartDate) throw svc.httpError(400, 'weekStartDate query param is required.');
    const week = await svc.getMyWeek(req.user.userId, weekStartDate);
    res.json(week); // null if nothing saved for that week yet
  } catch (e) { next(e); }
};

const getHistory = async (req, res, next) => {
  try { res.json(await svc.getMyHistory(req.user.userId)); } catch (e) { next(e); }
};

const saveDraft = async (req, res, next) => {
  try { res.json(await svc.saveWeek(req.user.userId, req.body, { submit: false })); } catch (e) { next(e); }
};

const submit = async (req, res, next) => {
  try { res.json(await svc.saveWeek(req.user.userId, req.body, { submit: true })); } catch (e) { next(e); }
};

const getDashboardAccess = async (req, res, next) => {
  try { res.json({ allowed: await isValidApprover(req.user.userId) }); } catch (e) { next(e); }
};

const getDashboardFilters = async (req, res, next) => {
  try { res.json(await svc.getDashboardFilters()); } catch (e) { next(e); }
};

const getDashboardSummary = async (req, res, next) => {
  try {
    const { employeeName, deptId, projectId, weekStart, weekEnd } = req.query;
    res.json(await svc.getDashboardSummary({ employeeName, deptId, projectId, weekStart, weekEnd }));
  } catch (e) { next(e); }
};

module.exports = { getMeta, getMine, getHistory, saveDraft, submit, getDashboardAccess, getDashboardFilters, getDashboardSummary, publicFormOptions, publicSubmit };
