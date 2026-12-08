"use strict";
const svc = require("../services/sheetImport.service");
const verificationQueue = require("../services/verificationQueue.service");
const sheetWriteBack = require("../services/sheetWriteBack.service");
const { companyIdOf } = require("../utils/company");
const { isValidId } = require("../utils/http");

const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });
const fail = (res, e) => {
  if (!e.code && !e.statusCode) console.error("[sheet-import]", e.message);
  const status = e.statusCode || { SHEET_CONFIG: 400, SEARCH_DISABLED: 409, SYNC_RUNNING: 409, SHEET_FETCH: 502 }[e.code] || 500;
  return res.status(status).json({ success: false, message: status === 500 ? "Sheet import failed" : e.message });
};
const ids = (req) => (Array.isArray(req.body?.candidateIds) ? req.body.candidateIds.filter(Boolean).map(String) : []);
const wrap = (fn) => async (req, res) => { try { return ok(res, await fn(req)); } catch (e) { return fail(res, e); } };

exports.status = wrap((req) => svc.getStatus({ companyId: companyIdOf(req) }));
exports.sync = wrap((req) =>
  svc.syncFromSheet({
    companyId: companyIdOf(req),
    triggerType: "MANUAL",
    triggeredBy: req.user?._id,
    triggeredByLabel: svc.labelOf(req),
    autoVerify: req.body?.autoVerify === true ? true : null,
  })
);
exports.items = wrap((req) =>
  svc.listItems({
    companyId: companyIdOf(req),
    limit: req.query.limit,
    page: req.query.page,
    allSources: req.query.allSources === "true",
  })
);
exports.syncLogs = wrap((req) =>
  svc.listSyncLogs({
    companyId: companyIdOf(req),
    page: req.query.page,
    limit: req.query.limit,
  })
);
exports.syncLogById = wrap(async (req) => {
  if (!isValidId(req.params.id)) {
    const e = new Error("Invalid sync log ID");
    e.statusCode = 400;
    throw e;
  }
  const log = await svc.getSyncLogById({ id: req.params.id, companyId: companyIdOf(req) });
  if (!log) {
    const e = new Error("Sync log not found");
    e.statusCode = 404;
    throw e;
  }
  return log;
});
exports.jobs = wrap((req) =>
  verificationQueue.getQueueStatusAndJobs({
    companyId: companyIdOf(req),
    limit: req.query.limit,
  })
);
exports.retryJobs = wrap((req) =>
  verificationQueue.retryFailedJobs({
    companyId: companyIdOf(req),
    jobIds: Array.isArray(req.body?.jobIds) ? req.body.jobIds.filter(isValidId) : null,
  })
);
exports.pushStatus = wrap((req) => {
  if (!isValidId(req.params.candidateId)) {
    const e = new Error("Invalid candidate ID");
    e.statusCode = 400;
    throw e;
  }
  return sheetWriteBack.pushCandidateStatusToSheet({
    candidateId: req.params.candidateId,
    bgvRunId: req.body?.bgvRunId,
    targetTab: req.body?.tab,
    companyId: companyIdOf(req),
    user: req.user,
  });
});

exports.confirm = wrap((req) => {
  if (!ids(req).length) { const e = new Error("candidateIds is required"); e.code = "SHEET_CONFIG"; throw e; }
  return svc.confirmCandidates({
    companyId: companyIdOf(req),
    candidateIds: ids(req),
    acknowledgeIncomplete: req.body?.acknowledgeIncomplete === true,
    by: svc.labelOf(req),
  });
});
exports.unconfirm = wrap((req) => svc.unconfirmCandidates({ companyId: companyIdOf(req), candidateIds: ids(req) }));
exports.startQueue = wrap((req) => svc.startQueue({ companyId: companyIdOf(req), candidateIds: ids(req) }));
exports.retry = wrap((req) => svc.retryFailed({ companyId: companyIdOf(req), candidateIds: ids(req) }));
exports.cancel = wrap((req) => svc.cancelQueued({ companyId: companyIdOf(req), candidateIds: ids(req) }));
