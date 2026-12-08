"use strict";

const Candidate = require("../models/Candidate");
const BgvRun = require("../models/BgvRun");
const { logEvent } = require("./verificationLog.service");
const { withCompanyFilter, companyIdOf } = require("../utils/company");

const REVIEW_ACTIONS = ["APPROVE", "REJECT", "NEEDS_REVIEW"];

const ACTION_MAP = {
  APPROVE: {
    status: "APPROVED",
    candidateVerificationStatus: "COMPLETED",
    runFinalResult: "CLEAR",
    runStatus: "COMPLETED",
    logAction: "REVIEWER_APPROVED",
  },
  REJECT: {
    status: "REJECTED",
    candidateVerificationStatus: "COMPLETED",
    runFinalResult: "ISSUE_FOUND",
    runStatus: "COMPLETED",
    logAction: "REVIEWER_REJECTED",
  },
  NEEDS_REVIEW: {
    status: "NEEDS_REVIEW",
    candidateVerificationStatus: "REVIEW_REQUIRED",
    runFinalResult: "REVIEW_REQUIRED",
    runStatus: "REVIEW_REQUIRED",
    logAction: "REVIEWER_NEEDS_REVIEW",
  },
};

const applyReviewerOverride = async ({
  candidateId,
  bgvRunId = null,
  action,
  note,
  user,
  companyId = null,
}) => {
  const normalizedAction = String(action || "").trim().toUpperCase();
  if (!REVIEW_ACTIONS.includes(normalizedAction)) {
    const e = new Error(`action must be one of: ${REVIEW_ACTIONS.join(", ")}`);
    e.statusCode = 400;
    throw e;
  }

  const trimmedNote = typeof note === "string" ? note.trim() : "";
  if (trimmedNote.length < 3 || trimmedNote.length > 2000) {
    const e = new Error("A reviewer note (3-2000 characters) is required for manual review decisions");
    e.statusCode = 400;
    throw e;
  }

  const cid = companyId || companyIdOf({ companyId, user });
  const candidate = await Candidate.findOne(withCompanyFilter(cid, { _id: candidateId }));
  if (!candidate) {
    const e = new Error("Candidate not found");
    e.statusCode = 404;
    throw e;
  }

  const mapped = ACTION_MAP[normalizedAction];
  const now = new Date();
  const previousStatus =
    candidate.reviewerDecision?.status ||
    candidate.faceVerification?.status ||
    candidate.verificationStatus ||
    "PENDING";

  const reviewerId = user?._id || user?.id || undefined;
  const reviewerName = user?.name || user?.email || "Reviewer";
  const reviewerEmail = user?.email || undefined;

  const decision = {
    action: normalizedAction,
    status: mapped.status,
    previousStatus,
    note: trimmedNote,
    reviewedBy: reviewerId,
    reviewedByName: reviewerName,
    reviewedByEmail: reviewerEmail,
    reviewedAt: now,
  };

  candidate.reviewerDecision = decision;
  candidate.reviewHistory = [...(candidate.reviewHistory || []), {
    action: normalizedAction,
    previousStatus,
    newStatus: mapped.status,
    note: trimmedNote,
    reviewedBy: reviewerId,
    reviewedByName: reviewerName,
    reviewedByEmail: reviewerEmail,
    reviewedAt: now,
  }];
  candidate.verificationStatus = mapped.candidateVerificationStatus;
  await candidate.save();

  let run = null;
  if (bgvRunId) {
    run = await BgvRun.findOne(withCompanyFilter(cid, { _id: bgvRunId, candidate: candidate._id }));
  } else {
    run = await BgvRun.findOne(withCompanyFilter(cid, { candidate: candidate._id })).sort({ createdAt: -1 });
  }

  if (run) {
    run.finalResult = mapped.runFinalResult;
    run.status = mapped.runStatus;
    run.finalResultReasons = [`Reviewer override (${reviewerName}): ${trimmedNote}`];
    run.finalResultComputedAt = now;
    run.reviewedAt = now;
    if (reviewerId) run.reviewedBy = reviewerId;
    run.notes = trimmedNote;
    run.reviewerDecision = decision;
    if (mapped.runStatus === "COMPLETED" && !run.completedAt) {
      run.completedAt = now;
    }
    await run.save();
  }

  await logEvent({
    companyId: candidate.companyId || cid,
    bgvRun: run?._id,
    candidate: candidate._id,
    action: mapped.logAction,
    previousStatus,
    newStatus: mapped.status,
    description: `Reviewer ${normalizedAction} (${reviewerName}): ${trimmedNote}`,
    performedBy: reviewerId,
    metadata: {
      action: normalizedAction,
      reviewerName,
      reviewerEmail,
      note: trimmedNote,
      faceStatus: candidate.faceVerification?.status || null,
      faceConfidence: candidate.faceVerification?.confidence_score ?? null,
      ocrStatus: candidate.documentVerification?.status || null,
      source: "MANUAL_OVERRIDE",
    },
  });

  // Auto write-back to Google Sheets when configured
  const writeBack = await require("./sheetWriteBack.service").triggerAutoWriteBack({
    candidateId: candidate._id,
    bgvRunId: run?._id,
    companyId: candidate.companyId || cid,
    user,
  });

  return {
    candidate,
    bgvRun: run,
    decision,
    sheetWriteBack: writeBack,
  };
};

module.exports = {
  REVIEW_ACTIONS,
  applyReviewerOverride,
};
