"use strict";

const VerificationJob = require("../models/VerificationJob");
const Candidate = require("../models/Candidate");
const BgvRun = require("../models/BgvRun");
const SheetSyncLog = require("../models/SheetSyncLog");
const { verifyCandidate } = require("./documentVerification.service");
const { triggerAutoWriteBack } = require("./sheetWriteBack.service");
const { normalizeCompanyId, withCompanyFilter } = require("../utils/company");

const num = (name, def, { min = 0, max = Infinity } = {}) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= min ? Math.min(v, max) : def;
};

const getQueueConfig = () => ({
  concurrency: Math.round(num("VERIFICATION_QUEUE_CONCURRENCY", 1, { min: 1, max: 3 })),
  delayMs: num(
    "VERIFICATION_QUEUE_DELAY_MS",
    num("SHEET_QUEUE_DELAY_MS", process.env.NODE_ENV === "test" ? 10 : 500)
  ),
  maxAttempts: Math.round(num("VERIFICATION_QUEUE_MAX_ATTEMPTS", 3, { min: 1, max: 10 })),
  backoffBaseMs: num("VERIFICATION_QUEUE_BACKOFF_MS", process.env.NODE_ENV === "test" ? 25 : 2000),
  searchEnabled: String(process.env.SHEET_SEARCH_ENABLED || "true").toLowerCase() !== "false",
});

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const workers = new Set();
const active = new Set();

const isRetryableError = (message = "") =>
  /timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|429|503|unavailable|rate limit|network/i.test(String(message));

const callHandler = (handler, { params = {}, body = {}, companyId = null } = {}) =>
  new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(b) { resolve({ status: this.statusCode, body: b }); return this; },
    };
    Promise.resolve(handler({ params, body, query: {}, headers: {}, user: null, companyId }, res))
      .catch((e) => resolve({ status: 500, body: { message: e.message } }));
  });

const recordFailureToSyncLog = async (job, errorMessage) => {
  if (!job.syncLog) return;
  try {
    await SheetSyncLog.updateOne(
      { _id: job.syncLog, "rowEvents.candidateId": job.candidate },
      { $push: { "rowEvents.$.errors": errorMessage } }
    );
  } catch {
    /* non-fatal */
  }
};

const processJob = async (job) => {
  const candidate = await Candidate.findById(job.candidate).lean();
  if (!candidate) {
    throw new Error("Candidate not found");
  }

  const stepUpdates = {};
  let hasRetryableFailure = false;
  let failureReason = "";

  // Step 1 & 2: Document OCR + Face verification (if doc/selfie URLs or images exist)
  if (job.runDocumentCheck || job.runFaceCheck) {
    const hasDocInputs = Boolean(
      candidate.idDocumentUrl || candidate.selfieUrl || candidate.documentVersion
    );
    if (hasDocInputs) {
      await VerificationJob.updateOne(
        { _id: job._id },
        {
          $set: {
            "steps.documentCheck.status": "RUNNING",
            "steps.documentCheck.updatedAt": new Date(),
            "steps.faceVerification.status": candidate.selfieUrl || candidate.documentVersion ? "RUNNING" : "SKIPPED",
            "steps.faceVerification.updatedAt": new Date(),
          },
        }
      );

      const docRes = await verifyCandidate(candidate._id, null, { bgvRunId: job.bgvRun });
      const docStatus = docRes?.ocr?.status || docRes?.status || "UNAVAILABLE";
      const faceStatus = docRes?.face?.status || docRes?.status || "UNAVAILABLE";

      if (docStatus === "UNAVAILABLE") {
        const msg = docRes?.ocr?.errors?.join("; ") || docRes?.errors?.join("; ") || "OCR unavailable";
        stepUpdates["steps.documentCheck"] = { status: "FAILED", message: msg, updatedAt: new Date() };
        if (isRetryableError(msg)) hasRetryableFailure = true;
        failureReason = msg;
      } else {
        stepUpdates["steps.documentCheck"] = { status: "COMPLETED", message: docStatus, updatedAt: new Date() };
      }

      if (candidate.selfieUrl || candidate.documentVersion) {
        if (faceStatus === "UNAVAILABLE") {
          const msg = docRes?.face?.errors?.join("; ") || docRes?.errors?.join("; ") || "Face service unavailable";
          stepUpdates["steps.faceVerification"] = { status: "FAILED", message: msg, updatedAt: new Date() };
          if (isRetryableError(msg)) hasRetryableFailure = true;
          failureReason = failureReason || msg;
        } else if (faceStatus === "UNUSABLE") {
          const msg = docRes?.face?.errors?.join("; ") || "No face detected / unusable image";
          stepUpdates["steps.faceVerification"] = { status: "FAILED", message: msg, updatedAt: new Date() };
          await recordFailureToSyncLog(job, msg);
        } else {
          stepUpdates["steps.faceVerification"] = { status: "COMPLETED", message: faceStatus, updatedAt: new Date() };
        }
      } else {
        stepUpdates["steps.faceVerification"] = { status: "SKIPPED", message: "No selfie provided", updatedAt: new Date() };
      }
    } else {
      stepUpdates["steps.documentCheck"] = { status: "SKIPPED", message: "No document URL", updatedAt: new Date() };
      stepUpdates["steps.faceVerification"] = { status: "SKIPPED", message: "No ID/selfie URL", updatedAt: new Date() };
    }
  }

  // Step 3: BGV run progression (when enabled)
  let runId = job.bgvRun || null;
  if (job.runBgvSearch && getQueueConfig().searchEnabled) {
    await VerificationJob.updateOne(
      { _id: job._id },
      { $set: { "steps.bgvRun.status": "RUNNING", "steps.bgvRun.updatedAt": new Date() } }
    );

    const { createBgvRun, searchBgvRun } = require("../controllers/bgvRun.controller");
    if (runId && !(await BgvRun.exists({ _id: runId }))) runId = null;
    if (!runId) {
      const created = await callHandler(createBgvRun, {
        body: { candidateId: String(candidate._id) },
        companyId: job.companyId,
      });
      if (created.status >= 300) {
        const msg = created.body?.message || "Failed to create BGV run";
        stepUpdates["steps.bgvRun"] = { status: "FAILED", message: msg, updatedAt: new Date() };
        if (isRetryableError(msg)) hasRetryableFailure = true;
        failureReason = failureReason || msg;
      } else {
        runId = created.body.data._id;
        stepUpdates.bgvRun = runId;
      }
    }

    if (runId) {
      const searched = await callHandler(searchBgvRun, {
        params: { id: String(runId) },
        companyId: job.companyId,
      });
      if (searched.status >= 300) {
        const msg = searched.body?.message || "BGV search failed";
        stepUpdates["steps.bgvRun"] = { status: "FAILED", message: msg, updatedAt: new Date() };
        if (isRetryableError(msg)) hasRetryableFailure = true;
        failureReason = failureReason || msg;
      } else {
        const runAfter = await BgvRun.findById(runId).select("status finalResult").lean();
        stepUpdates["steps.bgvRun"] = {
          status: runAfter?.status === "FAILED" ? "FAILED" : "COMPLETED",
          message: runAfter?.finalResult || runAfter?.status || "COMPLETED",
          updatedAt: new Date(),
        };
      }
    }
  } else {
    stepUpdates["steps.bgvRun"] = { status: "SKIPPED", message: "Manual search mode", updatedAt: new Date() };
  }

  // Step 4: Auto write-back to Google Sheet (if enabled on company connection)
  const wb = await triggerAutoWriteBack({
    candidateId: candidate._id,
    bgvRunId: runId,
    companyId: job.companyId,
  });
  stepUpdates["steps.sheetWriteBack"] = wb
    ? { status: "COMPLETED", message: `Pushed ${wb.outcome}`, updatedAt: new Date() }
    : { status: "SKIPPED", message: "Auto write-back off", updatedAt: new Date() };

  if (hasRetryableFailure) {
    await VerificationJob.updateOne({ _id: job._id }, { $set: stepUpdates });
    throw new Error(failureReason || "Transient verification failure");
  }

  await VerificationJob.updateOne(
    { _id: job._id },
    {
      $set: {
        ...stepUpdates,
        status: "COMPLETED",
        completedAt: new Date(),
        lastError: null,
      },
    }
  );
};

const workerLoop = async () => {
  for (;;) {
    const cfg = getQueueConfig();
    const now = new Date();
    const job = await VerificationJob.findOneAndUpdate(
      { status: "PENDING", nextRunAt: { $lte: now } },
      { $set: { status: "RUNNING", startedAt: now }, $inc: { attempts: 1 } },
      { sort: { nextRunAt: 1, sequenceNumber: 1, createdAt: 1 }, returnDocument: "after" }
    );
    if (!job) return;
    if (active.has(String(job._id))) continue;
    active.add(String(job._id));
    try {
      await processJob(job);
    } catch (error) {
      const msg = String(error?.message || error).slice(0, 500);
      const canRetry = job.attempts < (job.maxAttempts || cfg.maxAttempts) && isRetryableError(msg);
      if (canRetry) {
        const delay = cfg.backoffBaseMs * Math.pow(2, Math.max(0, job.attempts - 1));
        await VerificationJob.updateOne(
          { _id: job._id },
          {
            $set: {
              status: "PENDING",
              nextRunAt: new Date(Date.now() + delay),
              lastError: msg,
            },
          }
        );
      } else {
        await VerificationJob.updateOne(
          { _id: job._id },
          {
            $set: {
              status: "FAILED",
              completedAt: new Date(),
              lastError: msg,
            },
          }
        );
        await recordFailureToSyncLog(job, msg);
      }
    } finally {
      active.delete(String(job._id));
    }
    if (cfg.delayMs > 0) await pause(cfg.delayMs);
  }
};

const startWorkers = () => {
  const want = getQueueConfig().concurrency;
  while (workers.size < want) {
    const p = workerLoop()
      .catch((e) => console.error("[verification-queue]", e.message))
      .finally(() => {
        workers.delete(p);
        if (!workers.size) {
          VerificationJob.findOne({ status: "PENDING" })
            .sort({ nextRunAt: 1 })
            .select("nextRunAt")
            .lean()
            .then((nextJob) => {
              if (!nextJob) return;
              const waitMs = Math.max(0, new Date(nextJob.nextRunAt).getTime() - Date.now());
              if (waitMs === 0) startWorkers();
              else setTimeout(() => startWorkers(), waitMs + 5).unref?.();
            })
            .catch(() => {});
        }
      });
    workers.add(p);
  }
};

const enqueuePostImportJobs = async (items = [], { start = true } = {}) => {
  if (!Array.isArray(items) || !items.length) return { enqueued: 0, jobs: [] };
  const cfg = getQueueConfig();
  const created = [];
  const seqByCompany = new Map();
  const baseTime = Date.now();

  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx];
    const cid = normalizeCompanyId(item.companyId, { fallbackDefault: true });
    if (!seqByCompany.has(cid)) {
      const latest = await VerificationJob.findOne({ companyId: cid })
        .sort({ sequenceNumber: -1, createdAt: -1 })
        .select("sequenceNumber")
        .lean();
      seqByCompany.set(cid, Number(latest?.sequenceNumber) || 0);
    }
    const nextSeq = seqByCompany.get(cid) + 1;
    seqByCompany.set(cid, nextSeq);

    const docPayload = {
      companyId: cid,
      candidate: item.candidateId,
      syncLog: item.syncLogId || undefined,
      sequenceNumber: nextSeq,
      ...(Number.isFinite(Number(item.rowNumber)) ? { rowNumber: Number(item.rowNumber) } : {}),
      ...(item.jobId ? { jobId: String(item.jobId).trim() } : {}),
      jobType: item.runBgvSearch ? "POST_IMPORT_VERIFICATION" : "DOCUMENT_CHECK",
      status: "PENDING",
      runDocumentCheck: item.runDocumentCheck !== false,
      runFaceCheck: item.runFaceCheck !== false,
      runBgvSearch: Boolean(item.runBgvSearch),
      maxAttempts: cfg.maxAttempts,
      nextRunAt: new Date(baseTime + idx),
      ...(item.idempotencyKey ? { idempotencyKey: item.idempotencyKey } : {}),
    };
    try {
      const job = await VerificationJob.create(docPayload);
      created.push(job);
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }
  }
  if (created.length && start) {
    setImmediate(() => startWorkers());
  }
  return { enqueued: created.length, jobs: created };
};

const getQueueStatusAndJobs = async ({ companyId, limit = 100 } = {}) => {
  const scope = withCompanyFilter(companyId);
  const cfg = getQueueConfig();
  const [countsAgg, jobs] = await Promise.all([
    VerificationJob.aggregate([
      { $match: scope },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    VerificationJob.find(scope)
      .populate("candidate", "fullName email faceVerification documentVerification verificationStatus")
      .sort({ sequenceNumber: 1, createdAt: -1 })
      .limit(Math.min(Math.max(Number(limit) || 100, 1), 300))
      .lean(),
  ]);

  const countsMap = Object.fromEntries(countsAgg.map((c) => [c._id, c.count]));
  const summary = {
    pending: countsMap.PENDING || 0,
    running: countsMap.RUNNING || 0,
    completed: countsMap.COMPLETED || 0,
    failed: countsMap.FAILED || 0,
  };
  summary.total = summary.pending + summary.running + summary.completed + summary.failed;

  return {
    summary,
    jobs,
    config: { concurrency: cfg.concurrency, delayMs: cfg.delayMs },
  };
};

const retryFailedJobs = async ({ companyId, jobIds = null } = {}) => {
  const filter = withCompanyFilter(companyId, { status: "FAILED" });
  if (Array.isArray(jobIds) && jobIds.length) {
    filter._id = { $in: jobIds };
  }
  const res = await VerificationJob.updateMany(filter, {
    $set: { status: "PENDING", nextRunAt: new Date(), lastError: null, attempts: 0 },
  });
  const retried = res.modifiedCount ?? res.nModified ?? 0;
  if (retried) setImmediate(() => startWorkers());
  return { retried };
};

const resumeQueue = async () => {
  const res = await VerificationJob.updateMany(
    { status: "RUNNING" },
    { $set: { status: "PENDING", nextRunAt: new Date() } }
  );
  const pending = await VerificationJob.exists({ status: "PENDING", nextRunAt: { $lte: new Date() } });
  if (pending) setImmediate(() => startWorkers());
  return { requeued: res.modifiedCount ?? res.nModified ?? 0 };
};

const waitIdle = async () => {
  for (;;) {
    if (workers.size) {
      await Promise.all([...workers]);
      continue;
    }
    const nextJob = await VerificationJob.findOne({ status: "PENDING" })
      .sort({ nextRunAt: 1 })
      .select("nextRunAt")
      .lean();
    if (!nextJob) break;
    const waitMs = Math.max(0, new Date(nextJob.nextRunAt).getTime() - Date.now());
    if (waitMs > 0) await pause(waitMs + 10);
    startWorkers();
  }
};

module.exports = {
  getQueueConfig,
  enqueuePostImportJobs,
  getQueueStatusAndJobs,
  retryFailedJobs,
  resumeQueue,
  startWorkers,
  waitIdle,
  isRetryableError,
};
