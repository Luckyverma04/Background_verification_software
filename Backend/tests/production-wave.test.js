"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const dns = require("node:dns").promises;

const H = require("./helpers");
const sheet = require("../services/sheetImport.service");
const verificationQueue = require("../services/verificationQueue.service");

let ctx;
const NO_AUTH = { "X-No-Auth": "1" };
const bearer = (token, extra = {}) => ({ Authorization: `Bearer ${token}`, ...extra });

test.before(async () => {
  ctx = await H.startAll();
  process.env.GOOGLE_CLIENT_ID = "test-client";
  process.env.GOOGLE_CLIENT_SECRET = "test-secret";
  process.env.GOOGLE_REDIRECT_URI = "http://localhost:5000/api/google/callback";
  process.env.GOOGLE_TOKEN_KEY = "b".repeat(64);
  process.env.VERIFICATION_QUEUE_DELAY_MS = "0";
  process.env.VERIFICATION_QUEUE_BACKOFF_MS = "10";
});

test.after(async () => {
  await ctx.stop();
});

test("W1. Company ID signup, normalized login, company switch, and multi-tenant isolation", async () => {
  // Signup in ACME Corp (normalized -> ACME-CORP)
  const s1 = await ctx.call("POST", "/auth/signup", {
    name: "Acme Admin",
    email: "ops@acme.test",
    password: "acme-password-1",
    companyId: "  acme corp  ",
  }, NO_AUTH);
  assert.equal(s1.status, 201, JSON.stringify(s1.body));
  assert.equal(s1.body.data.user.companyId, "ACME-CORP");
  assert.equal(s1.body.data.user.role, "ADMIN");
  const acmeToken = s1.body.data.token;

  // Signup in Beta Inc
  const s2 = await ctx.call("POST", "/auth/signup", {
    name: "Beta Admin",
    email: "ops@beta.test",
    password: "beta-password-1",
    companyId: "BETA_INC",
  }, NO_AUTH);
  assert.equal(s2.status, 201);
  assert.equal(s2.body.data.user.companyId, "BETA_INC");
  const betaToken = s2.body.data.token;

  // Login with wrong companyId is refused
  const wrongCo = await ctx.call("POST", "/auth/login", {
    email: "ops@acme.test",
    password: "acme-password-1",
    companyId: "BETA_INC",
  }, NO_AUTH);
  assert.equal(wrongCo.status, 401);

  // Login with normalized companyId succeeds
  const okLogin = await ctx.call("POST", "/auth/login", {
    email: "ops@acme.test",
    password: "acme-password-1",
    companyId: "acme-corp",
  }, NO_AUTH);
  assert.equal(okLogin.status, 200);
  assert.equal(okLogin.body.data.user.companyId, "ACME-CORP");

  // Spoofed X-Company-Id header is rejected for single-company user
  const spoof = await ctx.call("GET", "/candidates", undefined, bearer(acmeToken, { "X-Company-Id": "BETA_INC" }));
  assert.equal(spoof.status, 403);

  // Unauthorized switch-company is rejected
  const badSwitch = await ctx.call("POST", "/auth/switch-company", { companyId: "BETA_INC" }, bearer(acmeToken));
  assert.equal(badSwitch.status, 403);

  // Create candidate & run in ACME-CORP
  const acmeCand = (await ctx.call("POST", "/candidates", {
    fullName: "Acme Candidate",
    email: "shared@example.com",
  }, bearer(acmeToken))).body.data;
  assert.equal(acmeCand.companyId, "ACME-CORP");

  const acmeRun = (await ctx.call("POST", "/bgv-runs", { candidateId: acmeCand._id }, bearer(acmeToken))).body.data;
  assert.equal(acmeRun.companyId, "ACME-CORP");

  // BETA_INC cannot see ACME's candidate, run, report, or stats
  const betaList = await ctx.call("GET", "/candidates", undefined, bearer(betaToken));
  assert.equal(betaList.body.data.length, 0);
  assert.equal((await ctx.call("GET", `/candidates/${acmeCand._id}`, undefined, bearer(betaToken))).status, 404);
  assert.equal((await ctx.call("GET", `/bgv-runs/${acmeRun._id}`, undefined, bearer(betaToken))).status, 404);
  assert.equal((await ctx.call("GET", `/bgv-runs/${acmeRun._id}/report`, undefined, bearer(betaToken))).status, 404);

  const betaStats = await ctx.call("GET", "/stats", undefined, bearer(betaToken));
  assert.equal(betaStats.body.data.totals.candidates, 0);
  assert.equal(betaStats.body.data.totals.runs, 0);

  // Regular ADMIN without isSuperAdmin cannot switch to another company
  await ctx.call("GET", "/auth/me"); // ensures Test Admin exists
  const regularAdminSwitch = await ctx.call("POST", "/auth/switch-company", { companyId: "ACME-CORP" });
  assert.equal(regularAdminSwitch.status, 403);

  // Explicit Superadmin (isSuperAdmin: true) CAN switch between companies
  await ctx.models.User.updateOne({ role: "ADMIN", companyId: "DEFAULT" }, { $set: { isSuperAdmin: true } });
  const sw = await ctx.call("POST", "/auth/switch-company", { companyId: "ACME-CORP" });
  assert.equal(sw.status, 200);
  assert.equal(sw.body.data.user.companyId, "ACME-CORP");
  const asAcme = await ctx.call("GET", "/candidates", undefined, bearer(sw.body.data.token));
  assert.equal(asAcme.body.data.length, 1);
  assert.equal(asAcme.body.data[0].fullName, "Acme Candidate");
});

test("W2. Duplicate detection (email, phone, idNumber) scoped by companyId and SheetSyncLog persistence", async () => {
  const s1 = await ctx.call("POST", "/auth/login", {
    email: "ops@acme.test",
    password: "acme-password-1",
    companyId: "ACME-CORP",
  }, NO_AUTH);
  const acmeToken = s1.body.data.token;

  // Existing candidate with ID number & phone in ACME-CORP
  await ctx.call("POST", "/candidates", {
    fullName: "Existing ID Person",
    email: "unique.id@acme.test",
    phone: "+1 555-222-3344",
    idNumber: "AB-998877",
  }, bearer(acmeToken));

  const HEAD = ["Job ID", "Candidate Name", "Email", "Contact Number(s)", "ID Number", "Profile Image URL"];
  const rows = [
    HEAD,
    ["J-100", "Fresh Import", "fresh@acme.test", "+1 555-111-0000", "ID-100", "https://img.example.com/ok.jpg"],
    ["J-101", "Dup By Email", "shared@example.com", "+1 555-888-9999", "ID-101", ""], // matches W1 Acme Candidate
    ["J-102", "Dup By Phone", "other.phone@acme.test", "5552223344", "ID-102", ""], // matches Existing ID Person phone
    ["J-103", "Dup By ID", "other.id@acme.test", "+1 555-777-6666", "ab 998877", ""], // matches Existing ID Person idNumber
    ["J-104", "", "missing.name@acme.test", "", "", ""], // missing required name -> FAILED row event
    ["J-105", "Bad Image Row", "badimg@acme.test", "+1 555-444-5555", "ID-105", "not-a-url"], // invalid image URL warning
  ];

  const summary = await sheet.syncFromSheet({
    rows,
    tab: "Candidates",
    sourceId: "SHEET_ACME_1",
    companyId: "ACME-CORP",
    triggerType: "MANUAL",
  });

  assert.equal(summary.imported, 2);
  assert.equal(summary.linkedExisting, 3);
  assert.equal(summary.failedCount, 1);

  // Sync log is persisted and scoped to ACME-CORP
  const logsAcme = await ctx.call("GET", "/sheet-import/sync-logs", undefined, bearer(acmeToken));
  assert.equal(logsAcme.status, 200);
  assert.equal(logsAcme.body.data.logs.length, 1);
  const log = logsAcme.body.data.logs[0];
  assert.equal(log.importedCount, 2);
  assert.equal(log.skippedDuplicateCount, 3);
  assert.equal(log.failedCount, 1);
  assert.ok(log.rowEvents.some((e) => e.outcome === "FAILED" && /name is missing/i.test(e.reason)));
  assert.ok(log.rowEvents.some((e) => e.outcome === "DUPLICATE_LINKED" && /phone/i.test(e.reason)));
  assert.ok(log.rowEvents.some((e) => e.outcome === "DUPLICATE_LINKED" && /ID number/i.test(e.reason)));
  assert.ok(log.rowEvents.some((e) => e.candidateName === "Bad Image Row" && e.errors.some((x) => /profileImage/i.test(x))));

  // BETA_INC cannot see ACME's sync logs
  const s2 = await ctx.call("POST", "/auth/login", {
    email: "ops@beta.test",
    password: "beta-password-1",
    companyId: "BETA_INC",
  }, NO_AUTH);
  const betaLogs = await ctx.call("GET", "/sheet-import/sync-logs", undefined, bearer(s2.body.data.token));
  assert.equal(betaLogs.body.data.logs.length, 0);
});

test("W3. Post-import background verification queue executes OCR + Face with retries and error tracking", async () => {
  const s1 = await ctx.call("POST", "/auth/login", {
    email: "ops@acme.test",
    password: "acme-password-1",
    companyId: "ACME-CORP",
  }, NO_AUTH);
  const acmeToken = s1.body.data.token;

  const tesseract = require("tesseract.js");
  const origWorker = tesseract.createWorker;
  const origPost = axios.post;
  const origRequest = axios.request;
  const origLookup = dns.lookup;

  let id1Attempts = 0;
  tesseract.createWorker = async () => ({
    recognize: async () => ({ data: { text: "Queue Person ID-900", confidence: 92 } }),
    terminate: async () => {},
  });
  dns.lookup = async () => [{ address: "93.184.216.34", family: 4 }];
  axios.request = async (opts) => ({
    status: 200,
    headers: {},
    data: Buffer.from(String(opts?.url || "").includes("id1") || String(opts?.url || "").includes("s1") ? "img-ok" : "img-noface"),
  });
  axios.post = async (url, body, opts) => {
    if (String(url).includes("/compare")) {
      const idText = body && typeof body.get === "function" ? await body.get("id_document").text() : "";
      if (idText === "img-ok") {
        id1Attempts += 1;
        if (id1Attempts === 1) {
          // First attempt hits transient 503 -> triggers retry/backoff!
          return { status: 503, data: { errors: ["Face service temporarily unavailable"] } };
        }
        return {
          status: 200,
          data: { match: true, distance: 0.18, threshold_used: 0.4, confidence_score: 85, face_detected_id: true, face_detected_selfie: true, errors: [] },
        };
      }
      // Second candidate gets 422 no face detected
      return {
        status: 422,
        data: { match: false, distance: null, threshold_used: 0.4, face_detected_id: true, face_detected_selfie: false, errors: ["No face detected in selfie"] },
      };
    }
    return origPost(url, body, opts);
  };

  try {
    const HEAD = ["Job ID", "Candidate Name", "Email", "ID Number", "ID Document URL", "Selfie URL"];
    const summary = await sheet.syncFromSheet({
      rows: [
        HEAD,
        ["Q-OK", "Queue Person", "queue.ok@acme.test", "ID-900", "https://cdn.example.com/id1.jpg", "https://cdn.example.com/s1.jpg"],
        ["Q-NOFACE", "NoFace Person", "queue.noface@acme.test", "ID-901", "https://cdn.example.com/id2.jpg", "https://cdn.example.com/s2.jpg"],
      ],
      tab: "Docs",
      sourceId: "SHEET_ACME_DOCS",
      companyId: "ACME-CORP",
    });

    assert.equal(summary.queuedJobs, 2);
    await verificationQueue.waitIdle();

    const jobsRes = await ctx.call("GET", "/sheet-import/jobs", undefined, bearer(acmeToken));
    assert.equal(jobsRes.status, 200);
    assert.equal(jobsRes.body.data.summary.completed, 2);
    assert.equal(jobsRes.body.data.summary.pending, 0);

    const okCand = await ctx.models.Candidate.findOne({ companyId: "ACME-CORP", email: "queue.ok@acme.test" }).lean();
    assert.equal(okCand.faceVerification.status, "MATCH");
    assert.equal(okCand.documentVerification.status, "REVIEW_REQUIRED");

    const noFaceCand = await ctx.models.Candidate.findOne({ companyId: "ACME-CORP", email: "queue.noface@acme.test" }).lean();
    assert.equal(noFaceCand.faceVerification.status, "UNUSABLE");
    assert.ok(noFaceCand.faceVerification.errors.includes("No face detected in selfie"));

    // Sync log recorded the post-import "No face detected in selfie" error on the row event
    const syncLog = await ctx.models.SheetSyncLog.findById(summary.syncLogId).lean();
    const noFaceEvent = syncLog.rowEvents.find((e) => e.email === "queue.noface@acme.test");
    assert.ok(noFaceEvent.errors.some((e) => /No face detected in selfie/.test(e)));
  } finally {
    tesseract.createWorker = origWorker;
    axios.post = origPost;
    axios.request = origRequest;
    dns.lookup = origLookup;
  }
});

test("W4. Reviewer override (APPROVE/REJECT/NEEDS_REVIEW), audit trail, CSV/JSON/PDF export, and Google Sheets write-back", async () => {
  const s1 = await ctx.call("POST", "/auth/login", {
    email: "ops@acme.test",
    password: "acme-password-1",
    companyId: "ACME-CORP",
  }, NO_AUTH);
  const acmeToken = s1.body.data.token;

  const cand = await ctx.models.Candidate.findOne({ companyId: "ACME-CORP", email: "queue.noface@acme.test" }).lean();

  // Note is mandatory
  const missingNote = await ctx.call("POST", `/candidates/${cand._id}/review`, {
    action: "APPROVE",
    note: "",
  }, bearer(acmeToken));
  assert.equal(missingNote.status, 400);

  // Connect Google OAuth for ACME-CORP
  const origPost = axios.post;
  const origGet = axios.get;
  const origPut = axios.put;
  const sheetWrites = [];

  axios.post = async (url, body, opts) => {
    const u = String(url);
    if (u.startsWith("https://oauth2.googleapis.com")) {
      return { data: { access_token: "oauth-tok", refresh_token: "oauth-ref", expires_in: 3600 } };
    }
    if (u.includes("values:batchUpdate")) {
      sheetWrites.push({ type: "batchUpdate", url: u, body });
      return { data: { totalUpdatedCells: body.data?.length || 0 } };
    }
    if (u.includes(":append")) {
      sheetWrites.push({ type: "append", url: u, body });
      return { data: { updates: { updatedRows: 1 } } };
    }
    return origPost(url, body, opts);
  };
  axios.get = async (url, opts) => {
    const u = String(url);
    if (u.startsWith("https://sheets.googleapis.com/v4/spreadsheets/")) {
      if (u.includes("/values/")) {
        return {
          data: {
            values: [
              ["Job ID", "Candidate Name", "Email", "Verification Status", "Match Score", "Remarks", "Updated At"],
              ["Q-NOFACE", "NoFace Person", "queue.noface@acme.test", "", "", "", ""],
            ],
          },
        };
      }
      return { data: { sheets: [{ properties: { sheetId: 0, title: "Docs" } }] } };
    }
    return origGet(url, opts);
  };
  axios.put = async (url, body, opts) => {
    sheetWrites.push({ type: "put", url: String(url), body });
    return { data: {} };
  };

  try {
    const conn = await ctx.call("POST", "/google/connect", undefined, bearer(acmeToken));
    assert.equal(conn.status, 200);
    const oauthUrl = new URL(conn.body.data.url);
    assert.match(oauthUrl.searchParams.get("scope"), /auth\/spreadsheets(?!\.readonly)/);
    const state = oauthUrl.searchParams.get("state");
    await require("../services/googleOAuth.service").callback("code-123", state);

    const cfgRes = await ctx.call("POST", "/google/source", {
      sheetId: "SHEET_ACME_DOCS",
      tab: "Docs",
      autoWriteBack: true,
    }, bearer(acmeToken));
    assert.equal(cfgRes.status, 200);

    // Manual override APPROVE despite glare/no-face -> logs audit trail + triggers auto write-back!
    const overrideRes = await ctx.call("POST", `/candidates/${cand._id}/review`, {
      action: "APPROVE",
      note: "Verified manually via video call; selfie had heavy glare",
    }, bearer(acmeToken));
    assert.equal(overrideRes.status, 200, JSON.stringify(overrideRes.body));
    assert.equal(overrideRes.body.data.decision.status, "APPROVED");
    assert.equal(overrideRes.body.data.decision.reviewedByName, "Acme Admin");
    assert.ok(sheetWrites.length >= 1, "auto write-back pushed status to sheet");

    // Manual Push Status to Sheet also works on demand
    const pushRes = await ctx.call("POST", `/candidates/${cand._id}/push-sheet`, {}, bearer(acmeToken));
    assert.equal(pushRes.status, 200, JSON.stringify(pushRes.body));
    assert.equal(pushRes.body.data.outcome, "VERIFIED");

    // Candidate audit logs show REVIEWER_APPROVED and SHEET_WRITEBACK
    const logs = await ctx.call("GET", `/verification-logs/candidate/${cand._id}`, undefined, bearer(acmeToken));
    assert.equal(logs.status, 200);
    assert.ok(logs.body.data.some((l) => l.action === "REVIEWER_APPROVED"));
    assert.ok(logs.body.data.some((l) => l.action === "SHEET_WRITEBACK"));

    // Exports (JSON, CSV, PDF) include reviewer sign-off and remarks
    const jsonExp = await ctx.call("GET", `/documents/${cand._id}/export?format=json`, undefined, bearer(acmeToken));
    assert.equal(jsonExp.status, 200);
    assert.equal(jsonExp.body.reviewerSignOff.decision, "APPROVE");
    assert.equal(jsonExp.body.reviewerSignOff.reviewerName, "Acme Admin");
    assert.match(jsonExp.body.reviewerSignOff.remarks, /heavy glare/);

    const csvRes = await fetch(`${ctx.base}/documents/${cand._id}/export?format=csv`, {
      headers: bearer(acmeToken),
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.match(csvText, /Reviewer Sign-Off/);
    assert.match(csvText, /Acme Admin/);
    assert.match(csvText, /heavy glare/);

    const pdfRes = await fetch(`${ctx.base}/documents/${cand._id}/export?format=pdf`, {
      headers: bearer(acmeToken),
    });
    assert.equal(pdfRes.status, 200);
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal(pdfBuf.subarray(0, 4).toString(), "%PDF");

    // W5. Google OAuth diagnostics, source reuse (no 409 when updating/re-saving), disconnect, and callback redirect
    const diag = await ctx.call("GET", "/google/diagnostics", undefined, bearer(acmeToken));
    assert.equal(diag.status, 200);
    assert.equal(diag.body.data.configured, true);
    assert.equal(diag.body.data.redirectUri, "http://localhost:5000/api/google/callback");

    const reusedSrc = await ctx.call("POST", "/google/source", {
      sheetId: "https://docs.google.com/spreadsheets/d/SHEET_ACME_DOCS/edit",
      tab: "Docs",
      autoWriteBack: true,
    }, bearer(acmeToken));
    assert.equal(reusedSrc.status, 200);
    assert.equal(reusedSrc.body.reused, true);

    const disc = await ctx.call("DELETE", "/google", undefined, bearer(acmeToken));
    assert.equal(disc.status, 200);
    const afterDisc = await ctx.call("GET", "/google/status", undefined, bearer(acmeToken));
    assert.equal(afterDisc.body.data, null);

    // Calling /google/source while disconnected returns clear 409 message
    const unconnSrc = await ctx.call("POST", "/google/source", {
      sheetId: "SHEET_ACME_DOCS",
      tab: "Docs",
    }, bearer(acmeToken));
    assert.equal(unconnSrc.status, 409);
    assert.match(unconnSrc.body.message, /Connect your Google account first/i);

    // OAuth callback error redirects back to frontend with diagnostic query param
    const cbRes = await fetch(`${ctx.base}/google/callback?error=redirect_uri_mismatch`, { redirect: "manual" });
    assert.equal(cbRes.status, 302);
    assert.match(cbRes.headers.get("location") || "", /sheet-import\?google_error=.*redirect_uri_mismatch/);

    // Two concurrent /connect calls preserve both single-use states & preserve allowed Origin across 5173/5174
    const c1 = await ctx.call("POST", "/google/connect", undefined, bearer(acmeToken, { Origin: "http://localhost:5174" }));
    const c2 = await ctx.call("POST", "/google/connect", undefined, bearer(acmeToken, { Origin: "http://localhost:5173" }));
    const s1Param = new URL(c1.body.data.url).searchParams.get("state");
    const s2Param = new URL(c2.body.data.url).searchParams.get("state");
    assert.notEqual(s1Param, s2Param);

    process.env.CORS_ORIGIN = "http://localhost:5173,http://localhost:5174";
    const c3 = await ctx.call("POST", "/google/connect", undefined, bearer(acmeToken, { Origin: "http://localhost:5174" }));
    const s3Param = new URL(c3.body.data.url).searchParams.get("state");
    const cbOk = await fetch(`${ctx.base}/google/callback?code=auth-ok&state=${encodeURIComponent(s3Param)}`, { redirect: "manual" });
    assert.equal(cbOk.status, 302);
    assert.equal(cbOk.headers.get("location"), "http://localhost:5174/sheet-import?google_connected=1");

    // First state (s1Param) was NOT overwritten by c2/c3 and is still valid once
    const cbFirst = await fetch(`${ctx.base}/google/callback?code=auth-ok-1&state=${encodeURIComponent(s1Param)}`, { redirect: "manual" });
    assert.equal(cbFirst.status, 302);
    assert.match(cbFirst.headers.get("location") || "", /google_connected=1/);

    // Reusing s1Param fails cleanly
    const cbReuse = await fetch(`${ctx.base}/google/callback?code=auth-ok-1&state=${encodeURIComponent(s1Param)}`, { redirect: "manual" });
    assert.equal(cbReuse.status, 302);
    assert.match(cbReuse.headers.get("location") || "", /google_error=.*Expired%20or%20invalid/);

    // End-to-end POST /google/sync success (verifies syncFromSheet is a function with zero circular deps)
    await ctx.call("POST", "/google/source", { sheetId: "SHEET_ACME_DOCS", tab: "Docs" }, bearer(acmeToken));
    axios.get = async (url, opts) => {
      if (String(url).startsWith("https://sheets.googleapis.com/") && String(url).includes("/values/")) {
        return {
          data: {
            values: [
              ["Job ID", "Candidate Name", "Email"],
              ["OAuth-1", "OAuth Synced Person", "oauth.synced@acme.test"],
            ],
          },
        };
      }
      return origGet(url, opts);
    };
    const syncOk = await ctx.call("POST", "/google/sync", undefined, bearer(acmeToken));
    assert.equal(syncOk.status, 200, JSON.stringify(syncOk.body));
    assert.equal(syncOk.body.data.imported, 1);

    // Upstream Google 403 on POST /google/sync surfaces 502 with clear Google reason (not misleading 403)
    await ctx.call("POST", "/google/source", { sheetId: "SHEET_ACME_DOCS", tab: "Docs" }, bearer(acmeToken));
    axios.get = async (url, opts) => {
      if (String(url).startsWith("https://sheets.googleapis.com/")) {
        const err = new Error("Request failed with status code 403");
        err.response = { status: 403, data: { error: { message: "The caller does not have permission" } } };
        throw err;
      }
      return origGet(url, opts);
    };
    const sync403 = await ctx.call("POST", "/google/sync", undefined, bearer(acmeToken));
    assert.equal(sync403.status, 502);
    assert.match(sync403.body.message, /Google Sheets refused access \(403\): The caller does not have permission/);
  } finally {
    axios.post = origPost;
    axios.get = origGet;
    axios.put = origPut;
  }
});

test("W6. Verification queue runs strictly sequentially (concurrency = 1, #1 -> #2 -> #3) with zero overlap", async () => {
  const s1 = await ctx.call("POST", "/auth/login", {
    email: "ops@acme.test",
    password: "acme-password-1",
    companyId: "ACME-CORP",
  }, NO_AUTH);
  const acmeToken = s1.body.data.token;

  const origConcurrency = process.env.VERIFICATION_QUEUE_CONCURRENCY;
  delete process.env.VERIFICATION_QUEUE_CONCURRENCY;
  assert.equal(verificationQueue.getQueueConfig().concurrency, 1);

  const tesseract = require("tesseract.js");
  const origWorker = tesseract.createWorker;
  const origPost = axios.post;
  const origRequest = axios.request;
  const origLookup = dns.lookup;

  let activeCompare = 0;
  let maxConcurrent = 0;
  const startOrder = [];

  tesseract.createWorker = async () => ({
    recognize: async () => ({ data: { text: "SEQ-DOC", confidence: 90 } }),
    terminate: async () => {},
  });
  dns.lookup = async () => [{ address: "93.184.216.34", family: 4 }];
  axios.request = async (opts) => ({
    status: 200,
    headers: {},
    data: Buffer.from(String(opts?.url || "img")),
  });
  axios.post = async (url, body, opts) => {
    if (String(url).includes("/compare")) {
      activeCompare += 1;
      maxConcurrent = Math.max(maxConcurrent, activeCompare);
      const idText = body && typeof body.get === "function" ? await body.get("id_document").text() : "";
      const m = String(idText).match(/seq-(\d+)/);
      if (m) startOrder.push(Number(m[1]));
      await new Promise((r) => setTimeout(r, 15));
      activeCompare -= 1;
      return {
        status: 200,
        data: { match: true, distance: 0.15, threshold_used: 0.4, confidence_score: 88, face_detected_id: true, face_detected_selfie: true, errors: [] },
      };
    }
    return origPost(url, body, opts);
  };

  try {
    const HEAD = ["Job ID", "Candidate Name", "Email", "ID Number", "ID Document URL", "Selfie URL"];
    const summary = await sheet.syncFromSheet({
      rows: [
        HEAD,
        ["SEQ-1", "Seq One", "seq1@acme.test", "SEQ-ID-1", "https://cdn.example.com/seq-1-id.jpg", "https://cdn.example.com/seq-1-s.jpg"],
        ["SEQ-2", "Seq Two", "seq2@acme.test", "SEQ-ID-2", "https://cdn.example.com/seq-2-id.jpg", "https://cdn.example.com/seq-2-s.jpg"],
        ["SEQ-3", "Seq Three", "seq3@acme.test", "SEQ-ID-3", "https://cdn.example.com/seq-3-id.jpg", "https://cdn.example.com/seq-3-s.jpg"],
      ],
      tab: "SequentialTab",
      sourceId: "SHEET_ACME_SEQ",
      companyId: "ACME-CORP",
    });

    assert.equal(summary.queuedJobs, 3);
    await verificationQueue.waitIdle();

    assert.equal(maxConcurrent, 1);
    assert.deepEqual(startOrder, [1, 2, 3]);

    const jobsRes = await ctx.call("GET", "/sheet-import/jobs", undefined, bearer(acmeToken));
    assert.equal(jobsRes.status, 200);
    assert.equal(jobsRes.body.data.config.concurrency, 1);
    const seqNums = jobsRes.body.data.jobs.filter((j) => j.syncLog && String(j.syncLog) === String(summary.syncLogId)).map((j) => j.sequenceNumber);
    assert.equal(seqNums.length, 3);
    assert.ok(seqNums[0] < seqNums[1] && seqNums[1] < seqNums[2]);
  } finally {
    if (origConcurrency !== undefined) process.env.VERIFICATION_QUEUE_CONCURRENCY = origConcurrency;
    tesseract.createWorker = origWorker;
    axios.post = origPost;
    axios.request = origRequest;
    dns.lookup = origLookup;
  }
});

test("W7. Auto-sync watcher polls due connections, respects interval, and deduplicates repeat fetches", async () => {
  const googleOAuth = require("../services/googleOAuth.service");
  const s1 = await ctx.call("POST", "/auth/login", {
    email: "ops@acme.test",
    password: "acme-password-1",
    companyId: "ACME-CORP",
  }, NO_AUTH);
  const acmeToken = s1.body.data.token;

  const origGet = axios.get;
  const origPost = axios.post;

  let currentSheetRows = [
    ["Job ID", "Candidate Name", "Email", "ID Number"],
    ["AUTO-1", "Auto First", "auto1@acme.test", "AUTO-ID-1"],
  ];

  axios.post = async (url, body, opts) => {
    if (String(url).startsWith("https://oauth2.googleapis.com/token")) {
      return { data: { access_token: "fresh-access-token", expires_in: 3600 } };
    }
    return origPost(url, body, opts);
  };
  axios.get = async (url, opts) => {
    if (String(url).startsWith("https://sheets.googleapis.com/") && String(url).includes("/values/")) {
      return { data: { values: currentSheetRows } };
    }
    return origGet(url, opts);
  };

  try {
    // Enable auto-sync with 2-minute interval via PATCH /api/google/auto-sync
    await ctx.call("POST", "/google/source", { sheetId: "SHEET_ACME_AUTO", tab: "AutoTab", autoSync: false }, bearer(acmeToken));
    const toggleRes = await ctx.call("PATCH", "/google/auto-sync", { autoSync: true, autoVerify: true, pollIntervalMin: 2 }, bearer(acmeToken));
    assert.equal(toggleRes.status, 200);
    assert.equal(toggleRes.body.data.autoSync, true);
    assert.equal(toggleRes.body.data.effectiveIntervalMin, 2);

    // Tick 1: fetches initial 1 row
    const tick1 = await googleOAuth.pollAutoSyncTick({ now: new Date(Date.now() + 1000) });
    assert.equal(tick1.synced.length, 1);
    assert.equal(tick1.synced[0].result.imported, 1);
    assert.equal(tick1.synced[0].result.queuedJobs, 1);

    // Immediate tick right away is skipped because nextSync is ~2 minutes in the future
    const tickTooSoon = await googleOAuth.pollAutoSyncTick({ now: new Date(Date.now() + 5000) });
    assert.equal(tickTooSoon.checked, 0);

    // Add 1 new row to sheet while keeping existing AUTO-1 row
    currentSheetRows = [
      ["Job ID", "Candidate Name", "Email", "ID Number"],
      ["AUTO-1", "Auto First", "auto1@acme.test", "AUTO-ID-1"],
      ["AUTO-2", "Auto Second", "auto2@acme.test", "AUTO-ID-2"],
    ];

    // Tick 2 after interval elapses: deduplicates AUTO-1 and only imports/queues AUTO-2
    const tick2 = await googleOAuth.pollAutoSyncTick({ now: new Date(Date.now() + 3 * 60000) });
    assert.equal(tick2.synced.length, 1);
    assert.equal(tick2.synced[0].result.imported, 1);
    assert.equal(tick2.synced[0].result.alreadyImported, 1);
    assert.equal(tick2.synced[0].result.queuedJobs, 1);

    await verificationQueue.waitIdle();

    // Turn off auto-sync cleanly
    const offRes = await ctx.call("PATCH", "/google/auto-sync", { autoSync: false }, bearer(acmeToken));
    assert.equal(offRes.status, 200);
    assert.equal(offRes.body.data.autoSync, false);
  } finally {
    axios.get = origGet;
    axios.post = origPost;
  }
});

test("W8. Admin analytics (/api/stats) and recent footsteps (/api/verification-logs/recent) are company-scoped", async () => {
  const acmeLogin = await ctx.call("POST", "/auth/login", {
    email: "ops@acme.test",
    password: "acme-password-1",
    companyId: "ACME-CORP",
  }, NO_AUTH);
  const betaLogin = await ctx.call("POST", "/auth/login", {
    email: "ops@beta.test",
    password: "beta-password-1",
    companyId: "BETA_INC",
  }, NO_AUTH);
  const acmeToken = acmeLogin.body.data.token;
  const betaToken = betaLogin.body.data.token;

  const statsRes = await ctx.call("GET", "/stats?days=14", undefined, bearer(acmeToken));
  assert.equal(statsRes.status, 200);
  const analytics = statsRes.body.data.analytics;
  assert.ok(analytics);
  assert.equal(analytics.footstepsFunnel.length, 6);
  assert.equal(analytics.footstepsFunnel[0].key, "intake");
  assert.ok(analytics.footstepsFunnel[0].count >= 1);
  assert.ok(typeof analytics.rates.faceMatchRatePct === "number");
  assert.ok(analytics.sheetSyncStats.syncRuns >= 1);

  const logsRes = await ctx.call("GET", "/verification-logs/recent?limit=20", undefined, bearer(acmeToken));
  assert.equal(logsRes.status, 200);
  assert.ok(Array.isArray(logsRes.body.data));
  assert.ok(logsRes.body.data.length >= 1);
  assert.ok(logsRes.body.data.every((l) => l.companyId === "ACME-CORP"));

  // BETA_INC cannot see ACME's audit footsteps or stats counts
  const betaStats = await ctx.call("GET", "/stats?days=14", undefined, bearer(betaToken));
  assert.equal(betaStats.status, 200);
  assert.equal(betaStats.body.data.analytics.sheetSyncStats.syncRuns, 0);

  const betaLogs = await ctx.call("GET", "/verification-logs/recent?limit=20", undefined, bearer(betaToken));
  assert.equal(betaLogs.status, 200);
  assert.ok(betaLogs.body.data.every((l) => l.companyId === "BETA_INC"));
});
