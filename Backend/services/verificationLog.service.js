const mongoose = require("mongoose");

const VerificationLog = require("../models/VerificationLog");
const { DEFAULT_COMPANY_ID, normalizeCompanyId, withCompanyFilter } = require("../utils/company");

const isValidId = (id) => mongoose.Types.ObjectId.isValid(String(id));

/**
 * Create one VerificationLog row.
 *
 * `idempotencyKey` (optional) makes retries safe: when a log with the same
 * key already exists it is returned instead of creating a duplicate.
 */
const createVerificationLog = async ({
  companyId,
  bgvRun,
  candidate,
  action,
  previousStatus,
  newStatus,
  description,
  performedBy,
  metadata = {},
  idempotencyKey,
}) => {
  if (!candidate) {
    throw new Error("candidate is required");
  }

  if (!action) {
    throw new Error("action is required");
  }

  if (idempotencyKey) {
    const existing = await VerificationLog.findOne({ idempotencyKey });
    if (existing) return existing;
  }

  let resolvedCompanyId = companyId ? normalizeCompanyId(companyId) : "";
  if (!resolvedCompanyId && candidate) {
    const Candidate = require("../models/Candidate");
    const c = await Candidate.findById(candidate).select("companyId").lean();
    resolvedCompanyId = normalizeCompanyId(c?.companyId, { fallbackDefault: true });
  }

  try {
    return await VerificationLog.create({
      companyId: resolvedCompanyId || DEFAULT_COMPANY_ID,
      ...(bgvRun ? { bgvRun } : {}),
      candidate,
      action,
      previousStatus,
      newStatus,
      description,
      performedBy: performedBy && isValidId(performedBy) ? performedBy : undefined,
      metadata,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  } catch (error) {
    // Same event inserted by a parallel request: return that one.
    if (error && error.code === 11000 && idempotencyKey) {
      return VerificationLog.findOne({ idempotencyKey });
    }
    throw error;
  }
};

/**
 * Fire-and-forget logging used by the real BGV workflow.
 *
 * A failing log must NEVER break the BGV operation it describes, so this
 * never throws. Call it only AFTER the underlying operation succeeded
 * (or with a *_FAILED action when it failed) - it must not describe
 * something that did not happen.
 */
const logEvent = async (event) => {
  try {
    if (!event?.candidate) return null;
    if (!event?.bgvRun && !["REVIEWER_APPROVED", "REVIEWER_REJECTED", "REVIEWER_NEEDS_REVIEW", "DOCUMENT_VERIFIED", "FACE_VERIFIED", "SHEET_WRITEBACK", "SHEET_WRITEBACK_FAILED"].includes(event.action)) {
      return null;
    }
    return await createVerificationLog(event);
  } catch (error) {
    console.error(
      `VerificationLog write failed (${event?.action}):`,
      error.message
    );
    return null;
  }
};

const getVerificationLogsByRun = async (bgvRunId, companyId = null) => {
  const filter = companyId
    ? withCompanyFilter(companyId, { bgvRun: bgvRunId })
    : { bgvRun: bgvRunId };
  return VerificationLog.find(filter)
    .populate("candidate", "fullName email phone")
    .populate("performedBy", "name email")
    .sort({ createdAt: -1 });
};

const getVerificationLogsByCandidate = async (candidateId, companyId = null) => {
  const filter = companyId
    ? withCompanyFilter(companyId, { candidate: candidateId })
    : { candidate: candidateId };
  return VerificationLog.find(filter)
    .populate("candidate", "fullName email phone")
    .populate("performedBy", "name email")
    .sort({ createdAt: -1 });
};

const getRecentVerificationLogs = async (companyId = null, { limit = 25, action = null } = {}) => {
  const lim = Math.min(Math.max(Number(limit) || 25, 1), 100);
  const extra = action ? { action: String(action).trim().toUpperCase() } : {};
  const filter = companyId ? withCompanyFilter(companyId, extra) : extra;
  return VerificationLog.find(filter)
    .populate("candidate", "fullName email phone verificationStatus")
    .populate("performedBy", "name email role")
    .sort({ createdAt: -1 })
    .limit(lim)
    .lean();
};

const getVerificationLogById = async (logId, companyId = null) => {
  const filter = companyId
    ? withCompanyFilter(companyId, { _id: logId })
    : { _id: logId };
  return VerificationLog.findOne(filter)
    .populate("candidate", "fullName email phone")
    .populate("performedBy", "name email");
};

module.exports = {
  createVerificationLog,
  logEvent,
  getVerificationLogsByRun,
  getVerificationLogsByCandidate,
  getRecentVerificationLogs,
  getVerificationLogById,
};
