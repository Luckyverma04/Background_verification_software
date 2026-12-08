const BgvRun = require("../models/BgvRun");
const Candidate = require("../models/Candidate");
const CandidateMatch = require("../models/CandidateMatch");
const VerificationLog = require("../models/VerificationLog");
const VerificationJob = require("../models/VerificationJob");
const SheetSyncLog = require("../models/SheetSyncLog");
require("../models/User"); // registers the model used by populate("reviewedBy")
const { isValidId, sendError } = require("../utils/http");
const { withCompanyFilter, companyIdOf } = require("../utils/company");

const profileOf = (m) => {
  const sr = m.searchResult || {};
  return {
    matchId: m._id,
    platform: sr.platform || null,
    profileUrl: sr.profileUrl || null,
    name: sr.name || null,
    username: sr.username || null,
    jobTitle: sr.jobTitle || null,
    company: sr.company || null,
    location: sr.location || null,
    matchStatus: m.matchStatus || null,
    score: typeof m.similarityScore === "number" ? Math.round(m.similarityScore) : null,
    reviewStatus: m.reviewStatus,
    reviewedAt: m.reviewedAt || null,
    reviewer: m.reviewedBy ? { name: m.reviewedBy.name, email: m.reviewedBy.email } : null,
    notes: m.reviewerNotes || null,
    conflicts: (m.conflictingSignals || []).map((c) => ({ field: c.field, candidateValue: c.candidateValue, foundValue: c.searchResultValue })),
  };
};

// ==========================================
// GET /api/bgv-runs/:id/report
// Everything a printable verification report needs, in one response.
// ==========================================
const getRunReport = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidId(id)) return sendError(res, 400, "Invalid BGV run ID");

    const companyId = companyIdOf(req);
    const run = await BgvRun.findOne(withCompanyFilter(companyId, { _id: id }))
      .populate("reviewedBy", "name email")
      .lean();
    if (!run) return sendError(res, 404, "BGV run not found");
    const candidate = await Candidate.findById(run.candidate).lean();
    if (!candidate) return sendError(res, 404, "Candidate not found");

    const matches = await CandidateMatch.find({ bgvRun: id })
      .populate("searchResult")
      .populate("reviewedBy", "name email")
      .lean();

    const byReview = (st) => matches.filter((m) => m.reviewStatus === st)
      .sort((a, b) => (b.similarityScore || 0) - (a.similarityScore || 0))
      .map(profileOf);

    const countBy = (key) => matches.reduce((acc, m) => {
      const k = m[key] || "UNKNOWN";
      acc[k] = (acc[k] || 0) + 1;
      return acc;
    }, {});

    const pendingRelevant = matches.filter(
      (m) => m.reviewStatus === "PENDING" && ["STRONG", "POSSIBLE", "REVIEW_REQUIRED"].includes(m.matchStatus)
    ).length;

    const logs = await VerificationLog.find({ bgvRun: id })
      .sort({ createdAt: 1 })
      .limit(300)
      .populate("performedBy", "name")
      .lean();

    return res.status(200).json({
      success: true,
      data: {
        generatedAt: new Date(),
        generatedBy: req.user ? { name: req.user.name, email: req.user.email } : null,
        run: {
          _id: run._id,
          companyId: run.companyId || companyId,
          status: run.status,
          finalResult: run.finalResult || null,
          finalResultReasons: run.finalResultReasons || [],
          reviewedAt: run.reviewedAt || null,
          reviewedBy: run.reviewedBy ? { name: run.reviewedBy.name, email: run.reviewedBy.email } : null,
          notes: run.notes || null,
          reviewerDecision: run.reviewerDecision || candidate.reviewerDecision || null,
          createdAt: run.createdAt,
          startedAt: run.startedAt || null,
          completedAt: run.completedAt || null,
          totalSearchResults: run.totalSearchResults || matches.length,
        },
        candidate: {
          _id: candidate._id,
          companyId: candidate.companyId || companyId,
          fullName: candidate.fullName,
          email: candidate.email || null,
          phone: candidate.phone || null,
          dateOfBirth: candidate.dateOfBirth || null,
          address: candidate.address || null,
          location: candidate.location || null,
          currentCompany: candidate.currentCompany || null,
          currentJobTitle: candidate.currentJobTitle || null,
          experience: candidate.experience || [],
          education: candidate.education || [],
          sourceImageUrl: candidate.sourceImageUrl || null,
          faceVerification: candidate.faceVerification || null,
          documentVerification: candidate.documentVerification || null,
          reviewerDecision: candidate.reviewerDecision || null,
          reviewHistory: candidate.reviewHistory || [],
          sheetWriteBack: candidate.sheetWriteBack || null,
          sheetSource: candidate.sheetSource ? { jobId: candidate.sheetSource.jobId || null } : null,
        },
        summary: {
          discovered: matches.length,
          verified: matches.filter((m) => m.reviewStatus === "APPROVED").length,
          rejected: matches.filter((m) => m.reviewStatus === "REJECTED").length,
          pendingRelevant,
          byMatchStatus: countBy("matchStatus"),
        },
        verifiedProfiles: byReview("APPROVED"),
        rejectedProfiles: byReview("REJECTED"),
        timeline: logs.map((l) => ({
          at: l.createdAt,
          action: l.action,
          description: l.description || null,
          by: l.performedBy?.name || l.metadata?.reviewerLabel || null,
        })),
      },
    });
  } catch (error) {
    return next(error);
  }
};

// ==========================================
// GET /api/stats?days=14&tz=Asia/Kolkata
// Numbers for the dashboard charts.
// ==========================================
const safeTz = (tz) => {
  try {
    Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
};

const getStats = async (req, res, next) => {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 14, 7), 90);
    const tz = safeTz(String(req.query.tz || "UTC"));
    const since = new Date(Date.now() - (days - 1) * 24 * 60 * 60 * 1000);
    since.setUTCHours(0, 0, 0, 0);
    since.setTime(since.getTime() - 24 * 60 * 60 * 1000); // one extra day so every local day is covered

    const companyId = companyIdOf(req);
    const candScope = withCompanyFilter(companyId);
    const runScope = withCompanyFilter(companyId);

    const [
      candidates,
      runs,
      runsByStatus,
      runsByResult,
      runsPerDay,
      decisionsPerDay,
      decisionsByReviewer,
      faceBreakdown,
      docBreakdown,
      overrideBreakdown,
      writeBackPushed,
      queueBreakdown,
      sheetSyncAgg,
      auditLogsTotal,
    ] = await Promise.all([
      Candidate.countDocuments(candScope),
      BgvRun.countDocuments(runScope),
      BgvRun.aggregate([{ $match: runScope }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
      BgvRun.aggregate([{ $match: runScope }, { $group: { _id: { $ifNull: ["$finalResult", "NONE"] }, count: { $sum: 1 } } }]),
      BgvRun.aggregate([
        { $match: withCompanyFilter(companyId, { createdAt: { $gte: since } }) },
        { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: tz } }, count: { $sum: 1 } } },
      ]),
      CandidateMatch.aggregate([
        { $match: withCompanyFilter(companyId, { reviewStatus: { $in: ["APPROVED", "REJECTED"] }, reviewedAt: { $gte: since } }) },
        {
          $group: {
            _id: { day: { $dateToString: { format: "%Y-%m-%d", date: "$reviewedAt", timezone: tz } }, status: "$reviewStatus" },
            count: { $sum: 1 },
          },
        },
      ]),
      CandidateMatch.aggregate([
        { $match: withCompanyFilter(companyId, { reviewStatus: { $in: ["APPROVED", "REJECTED"] }, reviewedAt: { $gte: since } }) },
        { $group: { _id: { user: "$reviewedBy", status: "$reviewStatus" }, count: { $sum: 1 } } },
        { $lookup: { from: "users", localField: "_id.user", foreignField: "_id", as: "user" } },
      ]),
      Candidate.aggregate([
        { $match: candScope },
        { $group: { _id: { $ifNull: ["$faceVerification.status", "PENDING"] }, count: { $sum: 1 } } },
      ]),
      Candidate.aggregate([
        { $match: candScope },
        { $group: { _id: { $ifNull: ["$documentVerification.status", "PENDING"] }, count: { $sum: 1 } } },
      ]),
      Candidate.aggregate([
        { $match: candScope },
        { $group: { _id: { $ifNull: ["$reviewerDecision.status", "NONE"] }, count: { $sum: 1 } } },
      ]),
      Candidate.countDocuments(withCompanyFilter(companyId, { "sheetWriteBack.status": "PUSHED" })),
      VerificationJob.aggregate([
        { $match: withCompanyFilter(companyId) },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      SheetSyncLog.aggregate([
        { $match: withCompanyFilter(companyId) },
        {
          $group: {
            _id: null,
            syncRuns: { $sum: 1 },
            imported: { $sum: "$importedCount" },
            updated: { $sum: "$updatedCount" },
            skippedDuplicates: { $sum: "$skippedDuplicateCount" },
            failed: { $sum: "$failedCount" },
          },
        },
      ]),
      VerificationLog.countDocuments(withCompanyFilter(companyId)),
    ]);

    // continuous list of local days, oldest first
    const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    const dayKeys = [];
    for (let i = days - 1; i >= 0; i--) dayKeys.push(fmt.format(new Date(Date.now() - i * 24 * 60 * 60 * 1000)));
    const runMap = Object.fromEntries(runsPerDay.map((r) => [r._id, r.count]));
    const decided = {};
    for (const d of decisionsPerDay) {
      decided[d._id.day] = decided[d._id.day] || { approved: 0, rejected: 0 };
      decided[d._id.day][d._id.status === "APPROVED" ? "approved" : "rejected"] += d.count;
    }

    const reviewers = {};
    for (const r of decisionsByReviewer) {
      const key = r._id.user ? String(r._id.user) : "unknown";
      const name = r.user?.[0]?.name || "Before login (unknown)";
      reviewers[key] = reviewers[key] || { name, approved: 0, rejected: 0 };
      reviewers[key][r._id.status === "APPROVED" ? "approved" : "rejected"] += r.count;
    }

    const toObj = (rows) => Object.fromEntries(rows.map((r) => [r._id || "NONE", r.count]));
    const faceMap = toObj(faceBreakdown);
    const docMap = toObj(docBreakdown);
    const overrideMap = toObj(overrideBreakdown);
    const queueMap = toObj(queueBreakdown);
    const resultMap = toObj(runsByResult);
    const statusMap = toObj(runsByStatus);
    const syncTotals = sheetSyncAgg[0] || {
      syncRuns: 0,
      imported: 0,
      updated: 0,
      skippedDuplicates: 0,
      failed: 0,
    };

    const faceStats = {
      match: faceMap.MATCH || 0,
      mismatch: faceMap.MISMATCH || 0,
      unusable: faceMap.UNUSABLE || 0,
      pending: (faceMap.PENDING || 0) + (faceMap.UNAVAILABLE || 0),
    };
    const documentStats = {
      verified: docMap.VERIFIED || 0,
      reviewRequired: docMap.REVIEW_REQUIRED || 0,
      missing: docMap.MISSING_DOCUMENTS || 0,
      pending: docMap.PENDING || 0,
    };
    const queueStats = {
      pending: queueMap.PENDING || 0,
      running: queueMap.RUNNING || 0,
      completed: queueMap.COMPLETED || 0,
      failed: queueMap.FAILED || 0,
    };
    const reviewerOverrides = {
      approved: overrideMap.APPROVED || 0,
      rejected: overrideMap.REJECTED || 0,
      needsReview: overrideMap.NEEDS_REVIEW || 0,
    };
    const docCheckedCount = documentStats.verified + documentStats.reviewRequired;
    const signedOffCount = reviewerOverrides.approved + reviewerOverrides.rejected + (statusMap.COMPLETED || 0);
    const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

    const footstepsFunnel = [
      { step: 1, key: "intake", label: "Candidate Intake", count: candidates, pct: candidates > 0 ? 100 : 0 },
      { step: 2, key: "docs", label: "OCR / Docs Checked", count: docCheckedCount, pct: pct(docCheckedCount, candidates) },
      { step: 3, key: "face", label: "Face Match Passed", count: faceStats.match, pct: pct(faceStats.match, candidates) },
      { step: 4, key: "bgv", label: "BGV Runs Started", count: runs, pct: pct(runs, candidates) },
      { step: 5, key: "review", label: "Reviewer Sign-Off", count: signedOffCount, pct: pct(signedOffCount, Math.max(runs, candidates)) },
      { step: 6, key: "writeback", label: "Sheet Write-Back", count: writeBackPushed, pct: pct(writeBackPushed, candidates) },
    ];

    return res.status(200).json({
      success: true,
      data: {
        days,
        timezone: tz,
        totals: { candidates, runs, auditLogs: auditLogsTotal },
        runsByStatus: statusMap,
        runsByResult: resultMap,
        daily: dayKeys.map((day) => ({
          day,
          runs: runMap[day] || 0,
          approved: decided[day]?.approved || 0,
          rejected: decided[day]?.rejected || 0,
        })),
        reviewers: Object.values(reviewers).sort((a, b) => b.approved + b.rejected - (a.approved + a.rejected)),
        analytics: {
          faceStats,
          documentStats,
          queueStats,
          sheetSyncStats: { ...syncTotals, writeBackPushed },
          reviewerOverrides,
          footstepsFunnel,
          rates: {
            faceMatchRatePct: pct(faceStats.match, Math.max(faceStats.match + faceStats.mismatch + faceStats.unusable, 1)),
            docCheckedRatePct: pct(docCheckedCount, candidates),
            clearRunRatePct: pct(resultMap.CLEAR || 0, runs),
            writeBackRatePct: pct(writeBackPushed, candidates),
          },
        },
      },
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = { getRunReport, getStats };
