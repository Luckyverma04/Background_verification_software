"use strict";

const crypto = require("crypto");
const axios = require("axios");
const Connection = require("../models/GoogleConnection");
const OAuthState = require("../models/GoogleOAuthState");
const { syncFromSheet } = require("./sheetImport.service");
const {
  key,
  encrypt,
  decrypt,
  credentials,
  getRedirectUri,
  getDiagnostics,
  hasWriteScope,
  access,
} = require("./googleToken.service");
const { DEFAULT_COMPANY_ID, normalizeCompanyId, withCompanyFilter } = require("../utils/company");

const STATE_TTL_MS = 15 * 60 * 1000;
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");

async function connect(owner, companyId = DEFAULT_COMPANY_ID, { frontendOrigin = null } = {}) {
  key();
  const config = credentials();
  if (!config.client_id || !config.client_secret || !config.redirect_uri) {
    const e = new Error(
      `Configure Google OAuth credentials first (missing: ${getDiagnostics().problems.join(", ")})`
    );
    e.statusCode = 400;
    throw e;
  }
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  const state = crypto.randomBytes(32).toString("base64url");
  const verifier = crypto.randomBytes(48).toString("base64url");
  const expiresAt = new Date(Date.now() + STATE_TTL_MS);

  await OAuthState.create({
    stateHash: hash(state),
    owner,
    companyId: cid,
    verifier: encrypt(verifier),
    redirectUri: config.redirect_uri,
    frontendOrigin: frontendOrigin || undefined,
    expiresAt,
  });

  const query = new URLSearchParams({
    client_id: config.client_id,
    redirect_uri: config.redirect_uri,
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    scope: "https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.readonly",
    state,
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  return "https://accounts.google.com/o/oauth2/v2/auth?" + query;
}

const upsertConnectionTokens = async ({ owner, companyId, encryptedTokens, grantedScope }) => {
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  const filter = withCompanyFilter(cid, { owner });
  const update = {
    $set: {
      owner,
      companyId: cid,
      tokens: encryptedTokens,
      ...(grantedScope ? { scope: grantedScope } : {}),
    },
    $unset: { verifier: 1, error: 1, stateHash: 1, stateExpires: 1 },
  };
  try {
    return await Connection.findOneAndUpdate(filter, update, {
      upsert: true,
      returnDocument: "after",
    });
  } catch (err) {
    if (err?.code === 11000 && /owner_1/.test(String(err.message))) {
      console.warn("[google-oauth] dropping legacy owner_1 unique index to support multi-company connections");
      await Connection.collection.dropIndex("owner_1").catch(() => {});
      return Connection.findOneAndUpdate(filter, update, {
        upsert: true,
        returnDocument: "after",
      });
    }
    throw err;
  }
};

async function callback(code, state) {
  const cleanState = String(state || "").trim();
  const stateHash = hash(cleanState);

  const pending = await OAuthState.findOneAndDelete({ stateHash }).select("+verifier");

  let legacyConn = null;
  if (!pending) {
    legacyConn = await Connection.findOneAndUpdate(
      { stateHash },
      { $unset: { stateHash: 1, stateExpires: 1 } }
    ).select("+verifier +tokens");
  }

  const record = pending || legacyConn;
  if (!record) {
    console.error(
      `[google-oauth] state lookup failed: not found in GoogleOAuthState or GoogleConnection (hashPrefix=${stateHash.slice(0, 12)}, stateLen=${cleanState.length})`
    );
    throw new Error("Expired or invalid OAuth state (not found or already consumed). Please click Connect Google again.");
  }

  const expiry = pending ? pending.expiresAt : legacyConn.stateExpires;
  if (expiry && new Date(expiry).getTime() <= Date.now()) {
    console.error(
      `[google-oauth] state expired: owner=${record.owner} companyId=${record.companyId || DEFAULT_COMPANY_ID} expiredAt=${new Date(expiry).toISOString()}`
    );
    throw new Error("OAuth state expired. Please click Connect Google again.");
  }

  const config = credentials();
  const redirectUri = pending?.redirectUri || config.redirect_uri;
  let codeVerifier;
  try {
    codeVerifier = decrypt(record.verifier);
  } catch (decErr) {
    console.error(`[google-oauth] verifier decrypt failed (check GOOGLE_TOKEN_KEY): ${decErr.message}`);
    throw new Error("Stored OAuth verifier could not be decrypted. Check GOOGLE_TOKEN_KEY and reconnect.");
  }

  let response;
  try {
    response = await axios.post(
      "https://oauth2.googleapis.com/token",
      new URLSearchParams({
        client_id: config.client_id,
        client_secret: config.client_secret,
        redirect_uri: redirectUri,
        code: String(code || ""),
        code_verifier: codeVerifier,
        grant_type: "authorization_code",
      }),
      { timeout: 15000 }
    );
  } catch (err) {
    const gErr = err?.response?.data?.error;
    const gDesc = err?.response?.data?.error_description;
    console.error(`[google-oauth] token exchange failed: status=${err?.response?.status} error=${gErr} desc=${gDesc} redirectUri=${redirectUri}`);
    if (gErr === "redirect_uri_mismatch") {
      throw new Error(
        `Google OAuth redirect_uri_mismatch: register ${redirectUri} in Google Cloud Console Authorized redirect URIs.`
      );
    }
    throw new Error(gDesc || gErr || "Failed to exchange Google OAuth authorization code.");
  }

  const cid = normalizeCompanyId(record.companyId, { fallbackDefault: true });
  const existingConn = await Connection.findOne(withCompanyFilter(cid, { owner: record.owner })).select("+tokens");
  let previous = {};
  if (existingConn?.tokens) {
    try { previous = decrypt(existingConn.tokens); } catch { previous = {}; }
  }
  const tokens = { ...previous, ...response.data, expiresAt: Date.now() + response.data.expires_in * 1000 };
  if (!tokens.refresh_token) {
    throw new Error("Google did not issue a refresh token. Disconnect and reconnect with consent.");
  }

  const grantedScope = response.data.scope || existingConn?.scope || "";
  await upsertConnectionTokens({
    owner: record.owner,
    companyId: cid,
    encryptedTokens: encrypt(tokens),
    grantedScope,
  });

  return { frontendOrigin: pending?.frontendOrigin || null, companyId: cid };
}

function effectiveIntervalMinFor(connection) {
  const rawConn = Number(connection?.pollIntervalMin);
  if (Number.isFinite(rawConn) && rawConn > 0) {
    return Math.min(Math.max(rawConn, 0.25), 1440);
  }
  const envMin = Number(process.env.SHEET_SYNC_INTERVAL_MIN);
  if (Number.isFinite(envMin) && envMin > 0) {
    return Math.min(Math.max(envMin, 0.25), 1440);
  }
  return 5;
}

function pollIntervalMsFor(connection) {
  return Math.round(effectiveIntervalMinFor(connection) * 60000);
}

async function setAutoSyncConfig({ owner, companyId = DEFAULT_COMPANY_ID, autoSync, autoVerify, autoWriteBack, pollIntervalMin }) {
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  const existing = await Connection.findOne(
    withCompanyFilter(cid, { owner, tokens: { $type: "string", $ne: "" } })
  ).select("_id autoSync autoVerify autoWriteBack pollIntervalMin");

  if (!existing) {
    const err = new Error("Connect your Google account first using 'Connect Google'.");
    err.statusCode = 409;
    throw err;
  }

  const update = {};
  if (typeof autoSync === "boolean") {
    update.autoSync = autoSync;
    update.nextSync = autoSync ? new Date() : null;
  }
  if (typeof autoVerify === "boolean") update.autoVerify = autoVerify;
  if (typeof autoWriteBack === "boolean") update.autoWriteBack = autoWriteBack;
  if (pollIntervalMin !== undefined) {
    const numMin = Number(pollIntervalMin);
    update.pollIntervalMin = Number.isFinite(numMin) && numMin > 0 ? Math.min(Math.max(numMin, 0.25), 1440) : null;
  }

  const updated = await Connection.findOneAndUpdate(
    { _id: existing._id },
    { $set: update },
    { returnDocument: "after" }
  ).lean();

  if (!updated) return null;
  delete updated.tokens;
  delete updated.stateHash;
  delete updated.verifier;
  return {
    ...updated,
    connected: true,
    hasWriteScope: hasWriteScope(updated.scope),
    needsReauth: !hasWriteScope(updated.scope),
    effectiveIntervalMin: effectiveIntervalMinFor(updated),
    redirectUri: getRedirectUri(),
  };
}

async function sync(owner, companyId = DEFAULT_COMPANY_ID, triggeredByUser = null) {
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  const connection = await Connection.findOneAndUpdate(
    withCompanyFilter(cid, {
      owner,
      tokens: { $type: "string", $ne: "" },
      $or: [{ leaseUntil: { $lt: new Date() } }, { leaseUntil: null }],
    }),
    { $set: { leaseUntil: new Date(Date.now() + 300000) } },
    { returnDocument: "after" }
  ).select("+tokens");
  if (!connection) {
    const e = new Error("Connect Google first or wait for the current sync");
    e.statusCode = 409;
    throw e;
  }
  try {
    if (!connection.sheetId || !connection.tab) {
      const e = new Error("Choose a spreadsheet and tab");
      e.statusCode = 400;
      throw e;
    }
    const token = await access(connection);
    const range = "'" + connection.tab.replace(/'/g, "''") + "'";
    let response;
    try {
      response = await axios.get(
        "https://sheets.googleapis.com/v4/spreadsheets/" +
          encodeURIComponent(connection.sheetId) +
          "/values/" +
          encodeURIComponent(range),
        { headers: { Authorization: "Bearer " + token }, timeout: 20000, maxContentLength: 10 * 1024 * 1024 }
      );
    } catch (err) {
      const upstreamStatus = err?.response?.status;
      const googleMsg = err?.response?.data?.error?.message || err?.message || "Google Sheets API error";
      if (upstreamStatus === 403) {
        const e = new Error(
          `Google Sheets refused access (403): ${googleMsg}. Ensure your connected Google account can access the spreadsheet and Google Sheets API is enabled.`
        );
        e.statusCode = 502;
        throw e;
      }
      if (upstreamStatus === 401) {
        const e = new Error("Google OAuth token expired or revoked (401). Please click Reconnect Google.");
        e.statusCode = 401;
        throw e;
      }
      if (upstreamStatus === 404) {
        const e = new Error(`Google Spreadsheet or tab "${connection.tab}" was not found (404).`);
        e.statusCode = 404;
        throw e;
      }
      const e = new Error(`Failed to read Google Sheet (${upstreamStatus || err.code || "network"}): ${googleMsg}`);
      e.statusCode = 502;
      throw e;
    }

    const result = await syncFromSheet({
      rows: response.data.values || [],
      tab: connection.tab,
      sourceId: connection.sheetId,
      companyId: cid,
      triggerType: triggeredByUser ? "OAUTH_SYNC" : "POLL",
      triggeredBy: triggeredByUser?._id || owner,
      triggeredByLabel: triggeredByUser?.name || triggeredByUser?.email || "Google OAuth auto-sync",
      autoVerify: Boolean(connection.autoVerify),
      googleOwner: owner,
    });
    await require("../models/Candidate").updateMany(
      withCompanyFilter(cid, {
        "sheetSource.spreadsheetId": connection.sheetId,
        "sheetSource.tab": connection.tab,
      }),
      { $set: { documentGoogleOwner: owner } }
    );
    await Connection.updateOne({ _id: connection._id }, { $set: { lastSync: new Date(), error: null } });
    return result;
  } catch (error) {
    await Connection.updateOne(
      { _id: connection._id },
      { $set: { error: error?.message || "Sync failed. Check Google consent, sheet access and tab name." } }
    );
    throw error;
  } finally {
    const nextSync = connection.autoSync ? new Date(Date.now() + pollIntervalMsFor(connection)) : null;
    await Connection.updateOne(
      { _id: connection._id },
      { $unset: { leaseUntil: 1 }, $set: { nextSync } }
    );
  }
}

async function pollAutoSyncTick({ now = new Date() } = {}) {
  const connections = await Connection.find({
    autoSync: true,
    tokens: { $type: "string", $ne: "" },
    sheetId: { $type: "string", $ne: "" },
    tab: { $type: "string", $ne: "" },
    $or: [{ nextSync: { $lte: now } }, { nextSync: null }, { nextSync: { $exists: false } }],
  }).select("owner companyId");

  const synced = [];
  const errors = [];
  for (const connection of connections) {
    try {
      const result = await sync(connection.owner, connection.companyId || DEFAULT_COMPANY_ID);
      synced.push({ companyId: connection.companyId, owner: String(connection.owner), result });
    } catch (err) {
      errors.push({ companyId: connection.companyId, owner: String(connection.owner), error: err?.message });
    }
  }
  return { checked: connections.length, synced, errors };
}

function startPolling() {
  const timer = setInterval(async () => {
    try {
      await pollAutoSyncTick({ now: new Date() });
    } catch {
      /* retry on the next tick after database recovery */
    }
  }, 30000);
  timer.unref();
  return timer;
}

module.exports = {
  connect,
  callback,
  sync,
  startPolling,
  pollAutoSyncTick,
  setAutoSyncConfig,
  pollIntervalMsFor,
  effectiveIntervalMinFor,
  access,
  getRedirectUri,
  getDiagnostics,
  hasWriteScope,
};
