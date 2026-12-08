"use strict";

const axios = require("axios");
const Candidate = require("../models/Candidate");
const BgvRun = require("../models/BgvRun");
const GoogleConnection = require("../models/GoogleConnection");
const { access } = require("./googleToken.service");
const { logEvent } = require("./verificationLog.service");
const { withCompanyFilter, normalizeCompanyId } = require("../utils/company");

const SHEETS_BASE = "https://sheets.googleapis.com/v4/spreadsheets";

const colLetter = (index) => {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
};

const normHeader = (h) => String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Derive the Google Sheet write-back status, confidence/score, and remarks from
 * the candidate's reviewer decision, face/document checks, and latest BGV run.
 */
const computeSheetOutcome = (candidate, bgvRun = null) => {
  const decision = candidate?.reviewerDecision || bgvRun?.reviewerDecision || null;
  const face = candidate?.faceVerification || null;
  const doc = candidate?.documentVerification || null;

  let status = "NEEDS_REVIEW";
  if (decision?.action === "APPROVE" || decision?.status === "APPROVED") {
    status = "VERIFIED";
  } else if (decision?.action === "REJECT" || decision?.status === "REJECTED") {
    status = "MISMATCH";
  } else if (decision?.action === "NEEDS_REVIEW" || decision?.status === "NEEDS_REVIEW") {
    status = "NEEDS_REVIEW";
  } else if (bgvRun?.finalResult === "ISSUE_FOUND" || face?.status === "MISMATCH") {
    status = "MISMATCH";
  } else if (
    bgvRun?.finalResult === "CLEAR" &&
    (!face?.status || face.status === "MATCH")
  ) {
    status = "VERIFIED";
  } else if (face?.status === "MATCH" && !bgvRun) {
    status = "VERIFIED";
  } else if (
    bgvRun?.finalResult === "REVIEW_REQUIRED" ||
    bgvRun?.finalResult === "INCONCLUSIVE" ||
    face?.status === "UNUSABLE" ||
    face?.status === "UNAVAILABLE" ||
    doc?.status === "REVIEW_REQUIRED" ||
    doc?.status === "UNUSABLE"
  ) {
    status = "NEEDS_REVIEW";
  }

  let score = null;
  if (typeof face?.confidence_score === "number") {
    score = Number(face.confidence_score.toFixed(1));
  } else if (typeof bgvRun?.matchedResults === "number" && bgvRun.totalSearchResults > 0) {
    score = Math.round((bgvRun.matchedResults / bgvRun.totalSearchResults) * 100);
  }

  const parts = [];
  if (decision?.note) parts.push(`Reviewer (${decision.reviewedByName || "reviewer"}): ${decision.note}`);
  if (face?.status) {
    const faceConf = typeof face.confidence_score === "number" ? ` (${face.confidence_score.toFixed(1)}%)` : "";
    parts.push(`Face: ${face.status}${faceConf}`);
  }
  if (doc?.status) parts.push(`OCR: ${doc.status}`);
  if (bgvRun?.finalResult) parts.push(`BGV: ${bgvRun.finalResult}`);
  if (!parts.length && bgvRun?.finalResultReasons?.length) {
    parts.push(bgvRun.finalResultReasons.join("; "));
  }
  if (face?.errors?.length) parts.push(`Errors: ${face.errors.join("; ")}`);

  return {
    status,
    score: score !== null ? String(score) : "",
    remarks: parts.join(" | ").slice(0, 1000),
    reviewer: decision?.reviewedByName || "",
    updatedAt: new Date().toISOString(),
  };
};

const findOAuthConnection = async ({ companyId, userId, candidate }) => {
  const cid = normalizeCompanyId(companyId || candidate?.companyId, { fallbackDefault: true });
  const candidatesToTry = [];
  if (userId) candidatesToTry.push({ owner: userId });
  if (candidate?.documentGoogleOwner) candidatesToTry.push({ owner: candidate.documentGoogleOwner });

  for (const q of candidatesToTry) {
    const conn = await GoogleConnection.findOne(
      withCompanyFilter(cid, { ...q, tokens: { $exists: true }, sheetId: { $exists: true, $ne: "" } })
    ).select("+tokens");
    if (conn) return conn;
  }

  return GoogleConnection.findOne(
    withCompanyFilter(cid, { tokens: { $exists: true }, sheetId: { $exists: true, $ne: "" } })
  ).select("+tokens");
};

const handleGoogleWriteError = (error) => {
  const status = error?.response?.status;
  const rawMsg = error?.response?.data?.error?.message || error?.message || "";
  if (status === 403 && /insufficient|scope|permission/i.test(rawMsg)) {
    const e = new Error("Google Sheet write permission missing. Reconnect your Google account to grant Sheets write access.");
    e.statusCode = 403;
    return e;
  }
  if (status === 401) {
    const e = new Error("Google OAuth token expired or revoked. Please reconnect Google.");
    e.statusCode = 401;
    return e;
  }
  if (status === 404) {
    const e = new Error("Configured Google Spreadsheet or tab was not found.");
    e.statusCode = 404;
    return e;
  }
  const e = new Error(rawMsg || "Failed to write status back to Google Sheets");
  e.statusCode = status && status >= 400 && status < 600 ? 502 : 500;
  return e;
};

const ensureTabExists = async ({ sheetId, tab, token }) => {
  const meta = await axios.get(`${SHEETS_BASE}/${encodeURIComponent(sheetId)}`, {
    params: { fields: "sheets.properties(sheetId,title)" },
    headers: { Authorization: `Bearer ${token}` },
    timeout: 15000,
  });
  const exists = (meta.data?.sheets || []).some((s) => s.properties?.title === tab);
  if (!exists) {
    await axios.post(
      `${SHEETS_BASE}/${encodeURIComponent(sheetId)}:batchUpdate`,
      { requests: [{ addSheet: { properties: { title: tab } } }] },
      { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 }
    );
  }
};

const pushCandidateStatusToSheet = async ({
  candidateId,
  bgvRunId = null,
  companyId = null,
  user = null,
  targetTab = null,
  targetSheetId = null,
} = {}) => {
  const candidate = await Candidate.findById(candidateId).select("+documentGoogleOwner").lean();
  if (!candidate) {
    const e = new Error("Candidate not found");
    e.statusCode = 404;
    throw e;
  }

  const cid = normalizeCompanyId(companyId || candidate.companyId, { fallbackDefault: true });
  const bgvRun = bgvRunId
    ? await BgvRun.findById(bgvRunId).lean()
    : await BgvRun.findOne({ candidate: candidate._id }).sort({ createdAt: -1 }).lean();

  const connection = await findOAuthConnection({ companyId: cid, userId: user?._id || user?.id, candidate });
  if (!connection) {
    const e = new Error("No connected Google OAuth account with a configured spreadsheet found for this company");
    e.statusCode = 409;
    throw e;
  }

  const sheetId = targetSheetId || candidate.sheetSource?.spreadsheetId || connection.sheetId;
  const tab = (targetTab || connection.writeBackTab || candidate.sheetSource?.tab || connection.tab || "").trim();
  if (!sheetId || !tab) {
    const e = new Error("Spreadsheet ID and target tab are required for Google Sheets write-back");
    e.statusCode = 400;
    throw e;
  }

  const outcome = computeSheetOutcome(candidate, bgvRun);
  const token = await access(connection);
  const headersAuth = { Authorization: `Bearer ${token}` };

  try {
    await ensureTabExists({ sheetId, tab, token });

    const quotedTab = `'${tab.replace(/'/g, "''")}'`;
    const valuesRes = await axios.get(`${SHEETS_BASE}/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(quotedTab)}`, {
      params: { majorDimension: "ROWS", valueRenderOption: "FORMATTED_VALUE" },
      headers: headersAuth,
      timeout: 20000,
    });
    const rows = Array.isArray(valuesRes.data?.values) ? valuesRes.data.values : [];

    const isDedicatedWriteTab = Boolean(connection.writeBackTab && connection.writeBackTab.trim() === tab && tab !== candidate.sheetSource?.tab);

    let headerRowIndex = 0;
    let headerRow = rows[0] ? [...rows[0]] : [];

    if (!rows.length || !headerRow.some((c) => String(c || "").trim())) {
      headerRow = isDedicatedWriteTab
        ? ["Candidate ID", "Job ID", "Candidate Name", "Email", "Verification Status", "Match Score", "Remarks", "Reviewer", "Updated At"]
        : ["Candidate Name", "Email", "Verification Status", "Match Score", "Remarks", "Updated At"];
      await axios.put(
        `${SHEETS_BASE}/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(`${quotedTab}!A1`)}`,
        { values: [headerRow] },
        { params: { valueInputOption: "USER_ENTERED" }, headers: headersAuth, timeout: 15000 }
      );
      rows[0] = headerRow;
    }

    const colMap = new Map();
    headerRow.forEach((h, idx) => {
      const n = normHeader(h);
      if (n && !colMap.has(n)) colMap.set(n, idx);
    });

    const ensureCol = (aliases, canonicalTitle) => {
      for (const a of aliases) {
        if (colMap.has(a)) return colMap.get(a);
      }
      const nextIdx = headerRow.length;
      headerRow.push(canonicalTitle);
      colMap.set(normHeader(canonicalTitle), nextIdx);
      return nextIdx;
    };

    const origHeaderLen = rows[0].length;
    const statusCol = ensureCol(["verificationstatus", "bgvstatus", "status", "outcome"], "Verification Status");
    const scoreCol = ensureCol(["matchscore", "confidencescore", "confidence", "score"], "Match Score");
    const remarksCol = ensureCol(["verificationremarks", "remarks", "reviewernotes", "notes"], "Remarks");
    const updatedCol = ensureCol(["verificationupdatedat", "updatedat", "lastupdated", "timestamp"], "Updated At");
    const reviewerCol = colMap.get("reviewer") ?? colMap.get("reviewedby") ?? null;

    if (headerRow.length > origHeaderLen) {
      const startCol = colLetter(origHeaderLen);
      const endCol = colLetter(headerRow.length - 1);
      await axios.put(
        `${SHEETS_BASE}/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(`${quotedTab}!${startCol}${headerRowIndex + 1}:${endCol}${headerRowIndex + 1}`)}`,
        { values: [headerRow.slice(origHeaderLen)] },
        { params: { valueInputOption: "USER_ENTERED" }, headers: headersAuth, timeout: 15000 }
      );
    }

    // Locate target row
    let targetRowNum = null;
    if (
      candidate.sheetSource?.tab === tab &&
      candidate.sheetSource?.spreadsheetId === sheetId &&
      Number.isInteger(candidate.sheetSource?.rowNumber) &&
      candidate.sheetSource.rowNumber >= 2
    ) {
      targetRowNum = candidate.sheetSource.rowNumber;
    } else {
      const candIdCol = colMap.get("candidateid");
      const jobCol = colMap.get("jobid") ?? colMap.get("id") ?? colMap.get("rowid");
      const emailCol = colMap.get("email") ?? colMap.get("emailid") ?? colMap.get("emailaddress");
      const targetJob = String(candidate.sheetSource?.jobId || "").trim().toLowerCase();
      const targetEmail = String(candidate.email || "").trim().toLowerCase();

      for (let i = 1; i < rows.length; i++) {
        const r = rows[i] || [];
        if (candIdCol !== undefined && String(r[candIdCol] || "").trim() === String(candidate._id)) {
          targetRowNum = i + 1;
          break;
        }
        if (jobCol !== undefined && targetJob && String(r[jobCol] || "").trim().toLowerCase() === targetJob) {
          targetRowNum = i + 1;
          break;
        }
        if (emailCol !== undefined && targetEmail && String(r[emailCol] || "").trim().toLowerCase() === targetEmail) {
          targetRowNum = i + 1;
          break;
        }
      }
    }

    if (targetRowNum) {
      const updates = [
        { range: `${quotedTab}!${colLetter(statusCol)}${targetRowNum}`, values: [[outcome.status]] },
        { range: `${quotedTab}!${colLetter(scoreCol)}${targetRowNum}`, values: [[outcome.score]] },
        { range: `${quotedTab}!${colLetter(remarksCol)}${targetRowNum}`, values: [[outcome.remarks]] },
        { range: `${quotedTab}!${colLetter(updatedCol)}${targetRowNum}`, values: [[outcome.updatedAt]] },
      ];
      if (reviewerCol !== null) {
        updates.push({ range: `${quotedTab}!${colLetter(reviewerCol)}${targetRowNum}`, values: [[outcome.reviewer]] });
      }
      await axios.post(
        `${SHEETS_BASE}/${encodeURIComponent(sheetId)}/values:batchUpdate`,
        { valueInputOption: "USER_ENTERED", data: updates },
        { headers: headersAuth, timeout: 15000 }
      );
    } else {
      const newRow = new Array(headerRow.length).fill("");
      const setIfPresent = (aliases, val) => {
        for (const a of aliases) {
          if (colMap.has(a)) {
            newRow[colMap.get(a)] = val;
            return;
          }
        }
      };
      setIfPresent(["candidateid"], String(candidate._id));
      setIfPresent(["jobid", "id", "rowid"], candidate.sheetSource?.jobId || "");
      setIfPresent(["candidatename", "fullname", "name"], candidate.fullName || "");
      setIfPresent(["email", "emailid", "emailaddress"], candidate.email || "");
      newRow[statusCol] = outcome.status;
      newRow[scoreCol] = outcome.score;
      newRow[remarksCol] = outcome.remarks;
      newRow[updatedCol] = outcome.updatedAt;
      if (reviewerCol !== null) newRow[reviewerCol] = outcome.reviewer;

      await axios.post(
        `${SHEETS_BASE}/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(quotedTab)}:append`,
        { values: [newRow] },
        { params: { valueInputOption: "USER_ENTERED", insertDataOption: "INSERT_ROWS" }, headers: headersAuth, timeout: 15000 }
      );
      targetRowNum = rows.length + 1;
    }

    const writeBackState = {
      status: "PUSHED",
      sheetId,
      tab,
      rowNumber: targetRowNum,
      outcome: outcome.status,
      score: outcome.score,
      remarks: outcome.remarks,
      lastPushedAt: new Date(),
      pushedBy: user?.name || user?.email || "system",
      error: null,
    };

    await Candidate.updateOne({ _id: candidate._id }, { $set: { sheetWriteBack: writeBackState } });
    await logEvent({
      companyId: cid,
      bgvRun: bgvRun?._id,
      candidate: candidate._id,
      action: "SHEET_WRITEBACK",
      newStatus: outcome.status,
      description: `Status ${outcome.status} pushed to Google Sheet tab "${tab}" (row ${targetRowNum})`,
      performedBy: user?._id || user?.id,
      metadata: { sheetId, tab, rowNumber: targetRowNum, score: outcome.score, remarks: outcome.remarks },
    });

    return writeBackState;
  } catch (error) {
    const mapped = handleGoogleWriteError(error);
    await Candidate.updateOne(
      { _id: candidate._id },
      {
        $set: {
          "sheetWriteBack.status": "FAILED",
          "sheetWriteBack.error": mapped.message,
          "sheetWriteBack.lastAttemptAt": new Date(),
          "sheetWriteBack.tab": tab,
          "sheetWriteBack.sheetId": sheetId,
        },
      }
    );
    await logEvent({
      companyId: cid,
      bgvRun: bgvRun?._id,
      candidate: candidate._id,
      action: "SHEET_WRITEBACK_FAILED",
      description: `Google Sheet write-back failed: ${mapped.message}`,
      performedBy: user?._id || user?.id,
      metadata: { sheetId, tab, error: mapped.message },
    });
    throw mapped;
  }
};

/**
 * Fire-and-forget automatic write-back when autoWriteBack is enabled on the
 * company's GoogleConnection. Never throws into the caller.
 */
const triggerAutoWriteBack = async ({ candidateId, bgvRunId = null, companyId = null, user = null } = {}) => {
  try {
    const candidate = await Candidate.findById(candidateId).select("companyId documentGoogleOwner").lean();
    if (!candidate) return null;
    const cid = normalizeCompanyId(companyId || candidate.companyId, { fallbackDefault: true });
    const conn = await GoogleConnection.findOne(
      withCompanyFilter(cid, {
        tokens: { $exists: true },
        autoWriteBack: true,
        sheetId: { $exists: true, $ne: "" },
      })
    ).select("_id");
    if (!conn) return null;
    return await pushCandidateStatusToSheet({ candidateId, bgvRunId, companyId: cid, user });
  } catch (error) {
    console.error("[sheet-writeback] auto write-back failed:", error.message);
    return null;
  }
};

module.exports = {
  computeSheetOutcome,
  pushCandidateStatusToSheet,
  triggerAutoWriteBack,
};
