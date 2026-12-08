"use strict";

/**
 * Google Sheet -> Candidates -> (human review / auto background queue) -> search queue.
 *
 * Guarantees: one source row = one candidate per company (unique index);
 * blanks never erase data; manual edits are never overwritten; duplicates
 * within the same companyId are detected cleanly; every sync run writes a
 * SheetSyncLog audit record; credentials stay server-side.
 */

const crypto = require("crypto");
const fs = require("fs");
const axios = require("axios");

const Candidate = require("../models/Candidate");
const BgvRun = require("../models/BgvRun");
const SheetImportRow = require("../models/SheetImportRow");
const SheetSyncState = require("../models/SheetSyncState");
const SheetSyncLog = require("../models/SheetSyncLog");
const map = require("../utils/sheetMapping");
const { DEFAULT_COMPANY_ID, normalizeCompanyId, withCompanyFilter } = require("../utils/company");
const verificationQueue = require("./verificationQueue.service");

const SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

const num = (name, def, { min = 0, max = Infinity } = {}) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= min ? Math.min(v, max) : def;
};

// ---------------------------------------------------------------- config
const parseSheetRef = (value) => {
  const v = String(value || "").trim();
  const id = v.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  const gid = v.match(/[#?&]gid=(\d+)/);
  return { id: id ? id[1] : v.replace(/[^a-zA-Z0-9-_].*$/, ""), gid: gid ? gid[1] : null };
};
const sheetIdFrom = (value) => parseSheetRef(value).id;

const loadCredentials = () => {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  let json = null;
  if (raw) {
    try {
      json = raw.trim().startsWith("{") ? JSON.parse(raw) : JSON.parse(fs.readFileSync(raw.trim(), "utf8"));
    } catch {
      const e = new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON / the key file could not be read");
      e.code = "SHEET_CONFIG";
      throw e;
    }
  }
  const email = json?.client_email || process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const key = (json?.private_key || process.env.GOOGLE_PRIVATE_KEY || "").replace(/\\n/g, "\n");
  return email && key ? { email, key } : null;
};

const getConfig = () => {
  const ref = parseSheetRef(process.env.GOOGLE_SHEET_ID);
  let creds = null;
  let credError = null;
  try { creds = loadCredentials(); } catch (e) { credError = e.message; }
  return {
    sheetId: ref.id,
    gid: ref.gid,
    tab: (process.env.GOOGLE_SHEET_TAB || "").trim(),
    creds,
    credError,
    configured: Boolean(ref.id && creds),
    searchEnabled: String(process.env.SHEET_SEARCH_ENABLED || "true").toLowerCase() !== "false",
    autoVerifyOnImport: String(process.env.SHEET_AUTO_VERIFY || "false").toLowerCase() === "true",
    pollMinutes: num("SHEET_SYNC_INTERVAL_MIN", 5),
    delayMs: num("SHEET_QUEUE_DELAY_MS", 2000),
    concurrency: Math.round(num("SHEET_QUEUE_CONCURRENCY", 1, { min: 1, max: 3 })),
    dateOrder: String(process.env.SHEET_DATE_ORDER || "MDY").toUpperCase() === "DMY" ? "DMY" : "MDY",
    maxRows: Math.round(num("SHEET_MAX_ROWS", 5000, { min: 1 })),
  };
};

// ---------------------------------------------------------------- google
const b64url = (input) => Buffer.from(input).toString("base64url");
let tokenCache = { token: null, exp: 0, email: null };

const getAccessToken = async (creds) => {
  if (tokenCache.token && tokenCache.email === creds.email && Date.now() < tokenCache.exp - 60000) return tokenCache.token;
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({ iss: creds.email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 }));
  let signature;
  try {
    signature = crypto.createSign("RSA-SHA256").update(`${head}.${claim}`).sign(creds.key).toString("base64url");
  } catch {
    const e = new Error("The Google private key is not a valid PEM key");
    e.code = "SHEET_CONFIG";
    throw e;
  }
  const res = await axios.post(
    TOKEN_URL,
    new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claim}.${signature}` }).toString(),
    { headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 20000 }
  );
  tokenCache = { token: res.data.access_token, exp: Date.now() + (Number(res.data.expires_in) || 3600) * 1000, email: creds.email };
  return tokenCache.token;
};

const sheetsGet = async (cfg, path, params) => {
  const token = await getAccessToken(cfg.creds);
  return axios.get(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cfg.sheetId)}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
    timeout: 30000,
  });
};

/** The tab to read: GOOGLE_SHEET_TAB, else the tab named by the URL's gid, else the first tab. */
const resolveTab = async (cfg) => {
  if (cfg.tab) return cfg.tab;
  const meta = await sheetsGet(cfg, "", { fields: "sheets.properties(sheetId,title)" });
  const tabs = (meta.data?.sheets || []).map((s) => s.properties).filter(Boolean);
  const byGid = cfg.gid ? tabs.find((t) => String(t.sheetId) === String(cfg.gid)) : null;
  return (byGid || tabs[0])?.title || "Sheet1";
};

const fetchValues = async (cfg, tab) => {
  const range = `'${tab.replace(/'/g, "''")}'`;
  const res = await sheetsGet(cfg, `/values/${encodeURIComponent(range)}`, { majorDimension: "ROWS", valueRenderOption: "FORMATTED_VALUE" });
  return Array.isArray(res.data?.values) ? res.data.values : [];
};

const friendlyGoogleError = (error, cfg) => {
  const status = error?.response?.status;
  if (error?.code === "SHEET_CONFIG") return error.message;
  if (status === 403) return `Google refused access. Share the sheet (Viewer) with ${cfg.creds?.email} and make sure the Google Sheets API is enabled for the project.`;
  if (status === 404) return "Sheet not found. Check GOOGLE_SHEET_ID.";
  if (status === 400) return "Google could not read that tab. Check GOOGLE_SHEET_TAB spelling.";
  if (status === 401 || error?.response?.data?.error === "invalid_grant") return "Google rejected the service-account key (wrong or revoked key, or wrong system clock).";
  return `Could not reach Google Sheets (${status || error?.code || error?.message}).`;
};

// ---------------------------------------------------------------- field-level sync
const iso = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v);
const canon = (v) => {
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return JSON.stringify(v.map((x) => (x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, iso(y)]).filter(([, y]) => y !== undefined && y !== null && y !== "").sort()) : x)));
  return String(iso(v)).trim();
};
const SCALARS = ["idDocumentUrl", "selfieUrl", "idNumber", "idType", "fullName", "email", "phone", "dateOfBirth", "address", "currentCompany", "currentJobTitle", "linkedin", "facebook", "twitter", "instagram", "github", "website", "sourceImageUrl"];

const toDbValue = (field, v) => (field === "dateOfBirth" ? new Date(`${v}T00:00:00.000Z`) : v);
const toDbArray = (field, arr) =>
  field === "experience" ? arr.map((x) => ({ ...x, ...(x.startDate ? { startDate: new Date(x.startDate) } : {}), ...(x.endDate ? { endDate: new Date(x.endDate) } : {}) })) : arr;

const applySourceUpdate = (candidate, incoming, snapshot = {}) => {
  const set = {};
  const kept = [];
  const decide = (field, cur, nextVal, prevVal, write) => {
    if (canon(nextVal) === "") return;
    if (canon(cur) === canon(nextVal)) return;
    if (canon(cur) === "" || canon(cur) === canon(prevVal)) write();
    else kept.push(field);
  };
  for (const f of SCALARS) decide(f, candidate[f], incoming[f], snapshot[f], () => { set[f] = toDbValue(f, incoming[f]); });
  for (const k of ["city", "state", "country"]) {
    decide(`location.${k}`, candidate.location?.[k], incoming.location?.[k], snapshot.location?.[k], () => { set[`location.${k}`] = incoming.location[k]; });
  }
  for (const f of ["experience", "education"]) {
    const nextVal = incoming[f]?.length ? incoming[f] : undefined;
    decide(f, candidate[f]?.length ? candidate[f] : undefined, nextVal, snapshot[f], () => { set[f] = toDbArray(f, nextVal); });
  }
  return { set, kept };
};

// ---------------------------------------------------------------- duplicates across rows (tenant-scoped)
const normIdNum = (v) => String(v || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");

/**
 * Find an existing candidate in the SAME companyId matching by:
 * 1. email (exact lowercase)
 * 2. idNumber (normalized alphanumeric, min 4 chars)
 * 3. phone (last 10 digits, min 7 digits)
 */
const findExistingCandidate = async (c, companyId = DEFAULT_COMPANY_ID) => {
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });

  if (c.email) {
    const byEmail = await Candidate.findOne(withCompanyFilter(cid, { email: c.email })).select("_id").lean();
    if (byEmail) return { id: byEmail._id, reason: "same email" };
  }

  const targetIdNum = normIdNum(c.idNumber);
  if (targetIdNum.length >= 4) {
    const withId = await Candidate.find(
      withCompanyFilter(cid, { idNumber: { $exists: true, $ne: "" } })
    )
      .select("_id idNumber")
      .limit(200)
      .lean();
    const idHit = withId.find((x) => normIdNum(x.idNumber) === targetIdNum);
    if (idHit) return { id: idHit._id, reason: "same ID number" };
  }

  const digits = map.clean(c.phone).replace(/\D/g, "");
  if (digits.length >= 7) {
    const tail = digits.slice(-10);
    const withPhone = await Candidate.find(
      withCompanyFilter(cid, { phone: { $exists: true, $ne: "" } })
    )
      .select("_id phone")
      .limit(500)
      .lean();
    const hit = withPhone.find((x) => String(x.phone).replace(/\D/g, "").slice(-10) === tail);
    if (hit) return { id: hit._id, reason: "same phone" };
  }

  return null;
};

// ---------------------------------------------------------------- sync
const syncingKeys = new Set();

const recordState = (cid, cfg, tab, patch) =>
  SheetSyncState.updateOne(
    { companyId: cid, sheetId: cfg.sheetId || "injected" },
    { $set: { companyId: cid, tab, ...patch }, $setOnInsert: { sheetId: cfg.sheetId || "injected" } },
    { upsert: true }
  ).catch((e) => console.error("[sheet-sync] recordState failed:", e.message));

const isHttpUrl = (v) => {
  try {
    const u = new URL(String(v || "").trim());
    return ["http:", "https:"].includes(u.protocol);
  } catch {
    return false;
  }
};

const syncFromSheet = async ({
  rows: injectedRows,
  tab: injectedTab,
  sourceId,
  companyId = DEFAULT_COMPANY_ID,
  triggerType = "MANUAL",
  triggeredBy = null,
  triggeredByLabel = null,
  autoVerify = null,
  googleOwner = null,
} = {}) => {
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  const cfg = { ...getConfig(), ...(sourceId ? { sheetId: sourceId } : {}) };
  if (!injectedRows && !cfg.configured) {
    const e = new Error(cfg.credError || "Google Sheet import is not configured (GOOGLE_SHEET_ID and a service account are required)");
    e.code = "SHEET_CONFIG";
    throw e;
  }

  const sheetId = cfg.sheetId || "injected";
  const lockKey = `${cid}:${sheetId}`;
  if (syncingKeys.has(lockKey)) {
    const e = new Error("A sync is already running");
    e.code = "SYNC_RUNNING";
    throw e;
  }
  syncingKeys.add(lockKey);

  const startedAt = new Date();
  const summary = {
    companyId: cid,
    sheetId: cfg.sheetId,
    tab: null,
    startedAt,
    totalRows: 0,
    imported: 0,
    alreadyImported: 0,
    updated: 0,
    linkedExisting: 0,
    skippedDuplicates: 0,
    failedCount: 0,
    queuedJobs: 0,
    syncLogId: null,
    skipped: [],
    error: null,
  };

  let tab = injectedTab || null;
  await recordState(cid, cfg, tab, { lastAttemptAt: startedAt });

  const syncLog = await SheetSyncLog.create({
    companyId: cid,
    sheetId,
    tab,
    triggerType,
    triggeredBy: triggeredBy || undefined,
    triggeredByLabel: triggeredByLabel || undefined,
    status: "RUNNING",
    startedAt,
  });
  summary.syncLogId = syncLog._id;

  const rowEvents = [];
  const jobsToEnqueue = [];
  const shouldAutoBgv = autoVerify === true || cfg.autoVerifyOnImport;

  try {
    let values;
    try {
      if (injectedRows) values = injectedRows;
      else { tab = await resolveTab(cfg); values = await fetchValues(cfg, tab); }
    } catch (error) {
      const e = new Error(friendlyGoogleError(error, cfg));
      e.code = error?.code === "SHEET_CONFIG" ? "SHEET_CONFIG" : "SHEET_FETCH";
      throw e;
    }

    summary.tab = tab;
    const detected = map.detectHeaders(values);
    if (!detected) {
      if (values.length < 2) {
        await finish(cid, cfg, tab, summary, syncLog, rowEvents);
        return summary;
      }
      const e = new Error('Could not find a header row with a "Candidate name" / "Name" column in the first 10 rows.');
      e.code = "SHEET_CONFIG";
      throw e;
    }

    const dataRows = values.slice(detected.index + 1, detected.index + 1 + cfg.maxRows);
    summary.totalRows = dataRows.length;

    for (let i = 0; i < dataRows.length; i++) {
      const rowNumber = detected.index + 2 + i;
      const row = dataRows[i];
      if (!row || !row.some((c) => map.clean(c))) continue;
      const mapped = map.mapRow(detected, row, { dateOrder: cfg.dateOrder });
      if (sourceId && mapped.rowKey) mapped.rowKey = JSON.stringify([tab, mapped.rowKey]);

      if (mapped.error) {
        summary.skipped.push({ row: rowNumber, reason: mapped.error });
        summary.failedCount += 1;
        rowEvents.push({
          rowNumber,
          outcome: "FAILED",
          reason: mapped.error,
          errors: [mapped.error],
        });
        continue;
      }

      const rowErrors = (mapped.invalid || []).map((x) => `${x.field}: ${x.reason}`);
      if (mapped.candidate.idDocumentUrl && !isHttpUrl(mapped.candidate.idDocumentUrl)) {
        rowErrors.push("idDocumentUrl: invalid image URL");
      }
      if (mapped.candidate.selfieUrl && !isHttpUrl(mapped.candidate.selfieUrl)) {
        rowErrors.push("selfieUrl: invalid image URL");
      }

      try {
        const res = await importRow({
          companyId: cid,
          cfg,
          sheetId,
          tab,
          rowNumber,
          mapped,
          summary,
          googleOwner,
        });

        if (res?.event) {
          rowEvents.push({
            ...res.event,
            ...(rowErrors.length ? { errors: rowErrors } : {}),
          });
        }

        if (res?.candidateId && (res.created || res.updated)) {
          const hasDocs = Boolean(mapped.candidate.idDocumentUrl || mapped.candidate.selfieUrl);
          if (hasDocs || shouldAutoBgv) {
            jobsToEnqueue.push({
              companyId: cid,
              candidateId: res.candidateId,
              syncLogId: syncLog._id,
              rowNumber,
              jobId: mapped.jobId || undefined,
              runDocumentCheck: hasDocs,
              runFaceCheck: hasDocs,
              runBgvSearch: shouldAutoBgv,
              idempotencyKey: `sync:${syncLog._id}:cand:${res.candidateId}`,
            });
          }
        }
      } catch (e) {
        const reason = e?.name === "ValidationError" ? "invalid candidate data" : "could not be saved";
        summary.skipped.push({ row: rowNumber, reason });
        summary.failedCount += 1;
        rowEvents.push({
          rowNumber,
          jobId: mapped.jobId || undefined,
          candidateName: mapped.candidate?.fullName,
          email: mapped.candidate?.email,
          outcome: "FAILED",
          reason,
          errors: [reason, ...rowErrors],
        });
      }
    }

    if (jobsToEnqueue.length) {
      const qRes = await verificationQueue.enqueuePostImportJobs(jobsToEnqueue);
      summary.queuedJobs = qRes.enqueued;
    }

    await finish(cid, cfg, tab, summary, syncLog, rowEvents);
    return summary;
  } catch (error) {
    summary.error = error.message;
    summary.finishedAt = new Date();
    await recordState(cid, cfg, tab, { lastError: error.message, lastSummary: summary });
    await SheetSyncLog.updateOne(
      { _id: syncLog._id },
      {
        $set: {
          tab,
          status: "FAILED",
          finishedAt: summary.finishedAt,
          totalRows: summary.totalRows,
          importedCount: summary.imported,
          updatedCount: summary.updated,
          skippedDuplicateCount: summary.linkedExisting,
          alreadyImportedCount: summary.alreadyImported,
          failedCount: summary.failedCount,
          queuedCount: summary.queuedJobs,
          error: error.message,
          rowEvents: rowEvents.slice(0, 500),
        },
      }
    ).catch(() => {});
    throw error;
  } finally {
    syncingKeys.delete(lockKey);
  }
};

const finish = async (cid, cfg, tab, summary, syncLog, rowEvents) => {
  summary.finishedAt = new Date();
  summary.skippedDuplicates = summary.linkedExisting;
  await recordState(cid, cfg, tab, { lastSuccessAt: summary.finishedAt, lastError: null, lastSummary: summary });
  if (syncLog) {
    await SheetSyncLog.updateOne(
      { _id: syncLog._id },
      {
        $set: {
          tab,
          status: "COMPLETED",
          finishedAt: summary.finishedAt,
          totalRows: summary.totalRows,
          importedCount: summary.imported,
          updatedCount: summary.updated,
          skippedDuplicateCount: summary.linkedExisting,
          alreadyImportedCount: summary.alreadyImported,
          failedCount: summary.failedCount,
          queuedCount: summary.queuedJobs,
          rowEvents: rowEvents.slice(0, 500),
        },
      }
    ).catch(() => {});
  }
};

const sourceOf = (cfg, tab, rowNumber, mapped, extra = {}) => ({
  spreadsheetId: cfg.sheetId || "injected",
  tab,
  rowNumber,
  ...mapped.source,
  invalidFields: mapped.invalid,
  ...extra,
});

const importRow = async ({ companyId, cfg, sheetId, tab, rowNumber, mapped, summary, googleOwner }) => {
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  const { rowKey, candidate: data } = mapped;
  const hash = map.hashOf(data, mapped.source);
  let row = await SheetImportRow.findOne({ companyId: cid, sheetId, rowKey });

  if (!row) {
    try {
      row = await SheetImportRow.create({
        companyId: cid,
        sheetId,
        tab,
        rowKey,
        jobId: mapped.jobId || undefined,
        rowNumber,
        status: "CLAIMED",
        lastSeenAt: new Date(),
      });
    } catch (e) {
      if (e?.code !== 11000) throw e;
      row = await SheetImportRow.findOne({ companyId: cid, sheetId, rowKey });
    }
  }

  if (row.status === "IMPORTED" || row.status === "LINKED_EXISTING") {
    summary.alreadyImported += 1;
    await SheetImportRow.updateOne({ _id: row._id }, { $set: { lastSeenAt: new Date(), rowNumber, tab } });
    if (row.status === "IMPORTED" && row.sourceHash !== hash && row.candidate && row.searchStatus !== "RUNNING") {
      const cand = await Candidate.findById(row.candidate).lean();
      if (cand) {
        const { set } = applySourceUpdate(cand, data, row.snapshot || {});
        set["sheetSource"] = {
          ...(cand.sheetSource || {}),
          ...sourceOf(cfg, tab, rowNumber, mapped),
          importedAt: cand.sheetSource?.importedAt,
          lastSyncedAt: new Date(),
        };
        if (googleOwner && !cand.documentGoogleOwner) set.documentGoogleOwner = googleOwner;
        await Candidate.updateOne({ _id: cand._id }, { $set: set });
        await SheetImportRow.updateOne(
          { _id: row._id },
          { $set: { sourceHash: hash, snapshot: data, lastUpdatedFromSourceAt: new Date() } }
        );
        summary.updated += 1;
        return {
          candidateId: cand._id,
          updated: true,
          event: {
            rowNumber,
            jobId: mapped.jobId || undefined,
            candidateId: cand._id,
            candidateName: cand.fullName,
            email: cand.email,
            outcome: "UPDATED",
            reason: "Updated changed fields from sheet",
          },
        };
      }
    }
    return { candidateId: row.candidate, updated: false };
  }

  // brand-new source row (status CLAIMED): link to an existing person within the same company, or create
  const existing = await findExistingCandidate(data, cid);
  if (existing) {
    await SheetImportRow.updateOne(
      { _id: row._id },
      {
        $set: {
          candidate: existing.id,
          status: "LINKED_EXISTING",
          duplicateReason: existing.reason,
          importedAt: new Date(),
          sourceHash: hash,
          searchStatus: "REVIEW",
        },
      }
    );
    // Safely fill any blank fields on the existing candidate from this row
    const existingCand = await Candidate.findById(existing.id).lean();
    if (existingCand) {
      const { set } = applySourceUpdate(existingCand, data, {});
      if (Object.keys(set).length) {
        await Candidate.updateOne({ _id: existing.id }, { $set: set });
      }
    }
    summary.linkedExisting += 1;
    summary.skippedDuplicates += 1;
    return {
      candidateId: existing.id,
      duplicate: true,
      event: {
        rowNumber,
        jobId: mapped.jobId || undefined,
        candidateId: existing.id,
        candidateName: data.fullName,
        email: data.email,
        outcome: "DUPLICATE_LINKED",
        reason: `Duplicate matched existing candidate (${existing.reason})`,
      },
    };
  }

  try {
    const created = await Candidate.create({
      ...data,
      companyId: cid,
      ...(googleOwner ? { documentGoogleOwner: googleOwner } : {}),
      ...(data.dateOfBirth ? { dateOfBirth: new Date(`${data.dateOfBirth}T00:00:00.000Z`) } : {}),
      ...(data.experience ? { experience: toDbArray("experience", data.experience) } : {}),
      verificationStatus: "INPUT_REVIEW",
      sheetSource: sourceOf(cfg, tab, rowNumber, mapped, { importedAt: new Date(), lastSyncedAt: new Date() }),
    });
    await SheetImportRow.updateOne(
      { _id: row._id },
      {
        $set: {
          candidate: created._id,
          status: "IMPORTED",
          importedAt: new Date(),
          sourceHash: hash,
          snapshot: data,
          searchStatus: "REVIEW",
        },
      }
    );
    summary.imported += 1;
    return {
      candidateId: created._id,
      created: true,
      event: {
        rowNumber,
        jobId: mapped.jobId || undefined,
        candidateId: created._id,
        candidateName: created.fullName,
        email: created.email,
        outcome: "IMPORTED",
      },
    };
  } catch (e) {
    // release the claim so the row is retried on the next sync
    await SheetImportRow.deleteOne({ _id: row._id, status: "CLAIMED" });
    throw e;
  }
};

// ---------------------------------------------------------------- listing (completeness is computed live)
const labelOf = (req) => map.clean(req?.user?.name || req?.user?.email) || "reviewer";

const listItems = async ({ companyId = DEFAULT_COMPANY_ID, limit = 500, page = 1, allSources = false } = {}) => {
  const cfg = getConfig();
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  const baseFilter = cfg.sheetId && !allSources ? { sheetId: cfg.sheetId } : {};
  const filter = withCompanyFilter(cid, baseFilter);

  const rows = await SheetImportRow.find(filter)
    .sort({ sheetId: 1, rowNumber: 1, _id: 1 })
    .skip((Math.max(1, Number(page) || 1) - 1) * Math.max(1, Math.min(Number(limit) || 500, 2000)))
    .limit(Math.max(1, Math.min(Number(limit) || 500, 2000)))
    .lean();

  const cands = await Candidate.find({ _id: { $in: rows.map((r) => r.candidate).filter(Boolean) } }).lean();
  const byId = new Map(cands.map((c) => [String(c._id), c]));
  const queued = rows
    .filter((r) => r.searchStatus === "QUEUED")
    .sort((a, b) => new Date(a.queuedAt) - new Date(b.queuedAt));
  const position = new Map(queued.map((r, i) => [String(r._id), i + 1]));

  return rows.map((r) => {
    const c = byId.get(String(r.candidate));
    const completeness = c ? map.assessCompleteness(c, c.sheetSource) : null;
    return {
      id: r._id,
      companyId: r.companyId || cid,
      rowNumber: r.rowNumber,
      jobId: r.jobId || c?.sheetSource?.jobId || null,
      candidateId: c?._id || null,
      name: c?.fullName || null,
      email: c?.email || null,
      faceStatus: c?.faceVerification?.status || "PENDING",
      documentStatus: c?.documentVerification?.status || "PENDING",
      reviewerDecision: c?.reviewerDecision || null,
      sheetWriteBack: c?.sheetWriteBack || null,
      importStatus: r.status,
      duplicateReason: r.duplicateReason || null,
      sourceDuplicateStatus: c?.sheetSource?.duplicateStatus || null,
      tenantName: c?.sheetSource?.tenantName || null,
      source: { spreadsheetId: r.sheetId, tab: r.tab || null },
      completeness,
      confirmed: Boolean(r.confirmedAt),
      confirmedAt: r.confirmedAt || null,
      confirmedBy: r.confirmedBy || null,
      incompleteOverride: Boolean(r.incompleteOverride),
      queueStatus: r.searchStatus,
      queuePosition: position.get(String(r._id)) || null,
      bgvRun: r.bgvRun || null,
      error: r.searchError || null,
      attempts: r.attempts || 0,
      searchFinishedAt: r.searchFinishedAt || null,
    };
  });
};

const getStatus = async ({ companyId = DEFAULT_COMPANY_ID } = {}) => {
  const cfg = getConfig();
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  const rowFilter = withCompanyFilter(cid, cfg.sheetId ? { sheetId: cfg.sheetId } : {});
  const stateFilter = cfg.sheetId ? withCompanyFilter(cid, { sheetId: cfg.sheetId }) : withCompanyFilter(cid);

  const [state, counts, running, latestSyncLog, jobSummary] = await Promise.all([
    SheetSyncState.findOne(stateFilter).sort({ updatedAt: -1 }).lean(),
    SheetImportRow.find(rowFilter).select("searchStatus confirmedAt").lean(),
    SheetImportRow.find(withCompanyFilter(cid, { searchStatus: "RUNNING" })).populate("candidate", "fullName").limit(3).lean(),
    SheetSyncLog.findOne(withCompanyFilter(cid)).sort({ startedAt: -1 }).lean(),
    verificationQueue.getQueueStatusAndJobs({ companyId: cid, limit: 1 }),
  ]);

  const n = (status, confirmed) =>
    counts.filter((x) => x.searchStatus === status && (confirmed === undefined || Boolean(x.confirmedAt) === confirmed)).length;
  const queue = {
    review: n("REVIEW"),
    reviewConfirmed: n("REVIEW", true),
    queued: n("QUEUED"),
    running: n("RUNNING"),
    done: n("DONE"),
    failed: n("FAILED"),
    current: running.map((r) => ({ candidateId: r.candidate?._id || null, name: r.candidate?.fullName || null, bgvRun: r.bgvRun || null })),
  };
  queue.total = queue.review + queue.queued + queue.running + queue.done + queue.failed;

  const isSyncing = [...syncingKeys].some((k) => k.startsWith(`${cid}:`));

  return {
    companyId: cid,
    configured: cfg.configured,
    problem: cfg.configured ? null : cfg.credError || (!cfg.sheetId ? "GOOGLE_SHEET_ID is not set" : "Service-account credentials are not set"),
    shareSheetWith: cfg.creds?.email || null,
    spreadsheetId: cfg.sheetId || null,
    tab: state?.tab || cfg.tab || null,
    pollingMinutes: cfg.pollMinutes,
    searchEnabled: cfg.searchEnabled,
    queueDelayMs: cfg.delayMs,
    queueConcurrency: cfg.concurrency,
    syncing: isSyncing,
    lastAttemptAt: state?.lastAttemptAt || null,
    lastSuccessAt: state?.lastSuccessAt || null,
    lastError: state?.lastError || null,
    lastSummary: state?.lastSummary || null,
    latestSyncLog,
    verificationQueue: jobSummary.summary,
    queue,
    message: queue.review > 0 ? "Candidate data imported. Please review completeness before starting searches." : null,
  };
};

const listSyncLogs = async ({ companyId = DEFAULT_COMPANY_ID, page = 1, limit = 25 } = {}) => {
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  const pg = Math.max(1, Number(page) || 1);
  const lim = Math.min(Math.max(1, Number(limit) || 25), 100);
  const filter = withCompanyFilter(cid);
  const [logs, total] = await Promise.all([
    SheetSyncLog.find(filter)
      .sort({ startedAt: -1 })
      .skip((pg - 1) * lim)
      .limit(lim)
      .lean(),
    SheetSyncLog.countDocuments(filter),
  ]);
  return { logs, total, page: pg, limit: lim };
};

const getSyncLogById = async ({ id, companyId = DEFAULT_COMPANY_ID }) => {
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  return SheetSyncLog.findOne(withCompanyFilter(cid, { _id: id })).lean();
};

// ---------------------------------------------------------------- review actions
const blocking = (a) => a.level === "INCOMPLETE" || a.invalid.length > 0;

const confirmCandidates = async ({ candidateIds, acknowledgeIncomplete = false, by = "reviewer", companyId = DEFAULT_COMPANY_ID }) => {
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  const out = { confirmed: [], needsAcknowledgement: [], notFound: [], notReviewable: [] };
  for (const id of candidateIds) {
    const row = await SheetImportRow.findOne(withCompanyFilter(cid, { candidate: id }));
    if (!row) { out.notFound.push(String(id)); continue; }
    if (row.searchStatus !== "REVIEW") { out.notReviewable.push({ candidateId: String(id), status: row.searchStatus }); continue; }
    const cand = await Candidate.findOne(withCompanyFilter(cid, { _id: id })).lean();
    if (!cand) { out.notFound.push(String(id)); continue; }
    const a = map.assessCompleteness(cand, cand.sheetSource);
    if (blocking(a) && !acknowledgeIncomplete) {
      out.needsAcknowledgement.push({ candidateId: String(id), name: cand.fullName, level: a.level, missing: a.missing, invalid: a.invalid });
      continue;
    }
    await SheetImportRow.updateOne({ _id: row._id, searchStatus: "REVIEW" }, { $set: { confirmedAt: new Date(), confirmedBy: by, incompleteOverride: blocking(a) } });
    await Candidate.updateOne({ _id: id, verificationStatus: "INPUT_REVIEW" }, { $set: { verificationStatus: "CONFIRMED", confirmedAt: new Date() } });
    out.confirmed.push(String(id));
  }
  return out;
};

const unconfirmCandidates = async ({ candidateIds, companyId = DEFAULT_COMPANY_ID }) => {
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  const r = await SheetImportRow.updateMany(
    withCompanyFilter(cid, { candidate: { $in: candidateIds }, searchStatus: "REVIEW" }),
    { $unset: { confirmedAt: 1, confirmedBy: 1 }, $set: { incompleteOverride: false } }
  );
  return { updated: r.modifiedCount ?? r.nModified ?? 0 };
};

const startQueue = async ({ candidateIds, companyId = DEFAULT_COMPANY_ID } = {}) => {
  const cfg = getConfig();
  if (!cfg.searchEnabled) {
    const e = new Error("Searching is switched off (SHEET_SEARCH_ENABLED=false)");
    e.code = "SEARCH_DISABLED";
    throw e;
  }
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  const baseFilter = { searchStatus: "REVIEW", confirmedAt: { $exists: true } };
  if (candidateIds?.length) baseFilter.candidate = { $in: candidateIds };
  const filter = withCompanyFilter(cid, baseFilter);
  const rows = await SheetImportRow.find(filter).sort({ rowNumber: 1 }).select("_id").lean();
  let t = Date.now();
  let queued = 0;
  for (const r of rows) {
    const res = await SheetImportRow.updateOne(
      { _id: r._id, searchStatus: "REVIEW", confirmedAt: { $exists: true } },
      { $set: { searchStatus: "QUEUED", queuedAt: new Date(t++), searchError: undefined } }
    );
    if (res.modifiedCount ?? res.nModified) queued += 1;
  }
  const skippedUnconfirmed = candidateIds?.length
    ? await SheetImportRow.countDocuments(
        withCompanyFilter(cid, { candidate: { $in: candidateIds }, searchStatus: "REVIEW", confirmedAt: { $exists: false } })
      )
    : 0;
  if (queued) startWorkers();
  return { queued, skippedUnconfirmed };
};

const retryFailed = async ({ candidateIds, companyId = DEFAULT_COMPANY_ID } = {}) => {
  const cfg = getConfig();
  if (!cfg.searchEnabled) { const e = new Error("Searching is switched off (SHEET_SEARCH_ENABLED=false)"); e.code = "SEARCH_DISABLED"; throw e; }
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  const baseFilter = { searchStatus: "FAILED" };
  if (candidateIds?.length) baseFilter.candidate = { $in: candidateIds };
  const r = await SheetImportRow.updateMany(withCompanyFilter(cid, baseFilter), { $set: { searchStatus: "QUEUED", queuedAt: new Date(), searchError: undefined } });
  const retried = r.modifiedCount ?? r.nModified ?? 0;
  if (retried) startWorkers();
  return { retried };
};

const cancelQueued = async ({ candidateIds, companyId = DEFAULT_COMPANY_ID } = {}) => {
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  const baseFilter = { searchStatus: "QUEUED" };
  if (candidateIds?.length) baseFilter.candidate = { $in: candidateIds };
  const r = await SheetImportRow.updateMany(withCompanyFilter(cid, baseFilter), { $set: { searchStatus: "REVIEW" } });
  return { cancelled: r.modifiedCount ?? r.nModified ?? 0 };
};

// ---------------------------------------------------------------- the queue (one candidate at a time)
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const workers = new Set();
const active = new Set();

const callHandler = (handler, { params = {}, body = {}, companyId = DEFAULT_COMPANY_ID } = {}) =>
  new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(b) { resolve({ status: this.statusCode, body: b }); return this; },
    };
    Promise.resolve(handler({ params, body, query: {}, headers: {}, user: null, companyId }, res))
      .catch((e) => resolve({ status: 500, body: { message: e.message } }));
  });

const processOne = async (row) => {
  const { createBgvRun, searchBgvRun } = require("../controllers/bgvRun.controller");
  let runId = row.bgvRun;
  if (runId && !(await BgvRun.exists({ _id: runId }))) runId = null;
  if (!runId) {
    const created = await callHandler(createBgvRun, {
      body: { candidateId: String(row.candidate) },
      companyId: row.companyId || DEFAULT_COMPANY_ID,
    });
    if (created.status >= 300) throw new Error(created.body?.message || "could not create the BGV run");
    runId = created.body.data._id;
    await SheetImportRow.updateOne({ _id: row._id }, { $set: { bgvRun: runId } });
  }
  const searched = await callHandler(searchBgvRun, {
    params: { id: String(runId) },
    companyId: row.companyId || DEFAULT_COMPANY_ID,
  });
  if (searched.status >= 300) throw new Error(searched.body?.message || "search failed");
  const after = await BgvRun.findById(runId).select("status error").lean();
  if (!after || ["FAILED", "SEARCHING", "MATCHING"].includes(after.status)) {
    throw new Error(after?.error?.message || `run ended as ${after?.status || "missing"}`);
  }
};

const workerLoop = async () => {
  for (;;) {
    const cfg = getConfig();
    if (!cfg.searchEnabled) return;
    const row = await SheetImportRow.findOneAndUpdate(
      { searchStatus: "QUEUED" },
      { $set: { searchStatus: "RUNNING", searchStartedAt: new Date(), searchError: undefined }, $inc: { attempts: 1 } },
      { sort: { queuedAt: 1 }, returnDocument: "after" }
    );
    if (!row) return;
    if (active.has(String(row._id))) continue;
    active.add(String(row._id));
    try {
      await processOne(row);
      await SheetImportRow.updateOne({ _id: row._id }, { $set: { searchStatus: "DONE", searchFinishedAt: new Date() } });
    } catch (e) {
      await SheetImportRow.updateOne({ _id: row._id }, { $set: { searchStatus: "FAILED", searchError: String(e.message || e).slice(0, 300), searchFinishedAt: new Date() } });
    } finally {
      active.delete(String(row._id));
    }
    await pause(cfg.delayMs);
  }
};

const startWorkers = () => {
  const want = getConfig().concurrency;
  while (workers.size < want) {
    const p = workerLoop()
      .catch((e) => console.error("[sheet-queue]", e.message))
      .finally(() => {
        workers.delete(p);
        if (!workers.size) SheetImportRow.exists({ searchStatus: "QUEUED" }).then((x) => x && getConfig().searchEnabled && startWorkers()).catch(() => {});
      });
    workers.add(p);
  }
};
const waitIdle = async () => {
  while (workers.size) await Promise.all([...workers]);
};

const resumeQueue = async () => {
  const stuck = await SheetImportRow.find({ searchStatus: "RUNNING" }).select("_id bgvRun").lean();
  for (const r of stuck) {
    if (r.bgvRun) await BgvRun.updateOne({ _id: r.bgvRun, status: { $in: ["SEARCHING", "MATCHING"] } }, { $set: { status: "FAILED", error: { message: "Interrupted by a server restart; the search was re-queued" } } });
    await SheetImportRow.updateOne({ _id: r._id, searchStatus: "RUNNING" }, { $set: { searchStatus: "QUEUED" } });
  }
  if (getConfig().searchEnabled && (await SheetImportRow.exists({ searchStatus: "QUEUED" }))) startWorkers();
  return { requeued: stuck.length };
};

// ---------------------------------------------------------------- polling
const startAutoSync = () => {
  resumeQueue().catch((e) => console.error("[sheet-queue] resume failed:", e.message));
  verificationQueue.resumeQueue().catch((e) => console.error("[verification-queue] resume failed:", e.message));
  const cfg = getConfig();
  if (cfg.pollMinutes <= 0 || !cfg.configured) return null;
  const tick = () =>
    syncFromSheet({ triggerType: "POLL", triggeredByLabel: "Scheduled service-account poll" })
      .then((s) => (s.imported || s.updated) && console.log(`[sheet-sync] ${s.imported} new, ${s.updated} updated`))
      .catch((e) => e.code !== "SYNC_RUNNING" && console.error("[sheet-sync] failed:", e.message));
  const timer = setInterval(tick, Math.max(cfg.pollMinutes, 1) * 60 * 1000);
  timer.unref?.();
  setTimeout(tick, 5000).unref?.();
  console.log(`[sheet-sync] polling the sheet every ${cfg.pollMinutes} min (not instant; use "Sync now" for an immediate read)`);
  return timer;
};

const _resetForTests = () => {
  tokenCache = { token: null, exp: 0, email: null };
  syncingKeys.clear();
};

module.exports = {
  syncFromSheet,
  getStatus,
  listItems,
  listSyncLogs,
  getSyncLogById,
  confirmCandidates,
  unconfirmCandidates,
  startQueue,
  retryFailed,
  cancelQueued,
  resumeQueue,
  startAutoSync,
  waitIdle,
  applySourceUpdate,
  findExistingCandidate,
  sheetIdFrom,
  parseSheetRef,
  labelOf,
  _resetForTests,
};
