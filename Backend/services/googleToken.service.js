"use strict";

const crypto = require("crypto");
const axios = require("axios");
const Connection = require("../models/GoogleConnection");

function key() {
  const value = Buffer.from(process.env.GOOGLE_TOKEN_KEY || "", "hex");
  if (value.length !== 32) {
    const e = new Error("GOOGLE_TOKEN_KEY must contain 64 hex characters");
    e.statusCode = 400;
    throw e;
  }
  return value;
}

function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

function decrypt(value) {
  const bytes = Buffer.from(value, "base64");
  const cipher = crypto.createDecipheriv("aes-256-gcm", key(), bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
}

const defaultRedirectUri = () => `http://localhost:${process.env.PORT || 5000}/api/google/callback`;

const getRedirectUri = () => (process.env.GOOGLE_REDIRECT_URI || defaultRedirectUri()).trim();

const credentials = () => ({
  client_id: (process.env.GOOGLE_CLIENT_ID || "").trim(),
  client_secret: (process.env.GOOGLE_CLIENT_SECRET || "").trim(),
  redirect_uri: getRedirectUri(),
});

const getDiagnostics = () => {
  const config = credentials();
  const problems = [];
  if (!config.client_id) problems.push("GOOGLE_CLIENT_ID is missing");
  if (!config.client_secret) problems.push("GOOGLE_CLIENT_SECRET is missing");
  if (!config.redirect_uri) problems.push("GOOGLE_REDIRECT_URI is missing");
  else {
    try {
      const u = new URL(config.redirect_uri);
      if (!/^https?:$/.test(u.protocol) || !u.pathname.endsWith("/api/google/callback")) {
        problems.push(`GOOGLE_REDIRECT_URI (${config.redirect_uri}) should end with /api/google/callback`);
      }
    } catch {
      problems.push(`GOOGLE_REDIRECT_URI (${config.redirect_uri}) is not a valid URL`);
    }
  }
  try {
    key();
  } catch (e) {
    problems.push(e.message);
  }
  return {
    configured: problems.length === 0,
    redirectUri: config.redirect_uri,
    problems,
  };
};

const hasWriteScope = (scopeStr) => {
  const s = String(scopeStr || "");
  if (!s) return true;
  return /(?:^|\s)https:\/\/www\.googleapis\.com\/auth\/spreadsheets(?:\s|$)/.test(s);
};

async function access(connection) {
  let tokens;
  try {
    tokens = decrypt(connection.tokens);
  } catch {
    const e = new Error("Stored Google OAuth token could not be decrypted. Disconnect and click Connect Google again.");
    e.statusCode = 401;
    throw e;
  }
  if (tokens.expiresAt < Date.now() + 60000) {
    try {
      const response = await axios.post(
        "https://oauth2.googleapis.com/token",
        new URLSearchParams({
          ...credentials(),
          refresh_token: tokens.refresh_token,
          grant_type: "refresh_token",
        }),
        { timeout: 15000 }
      );
      tokens = { ...tokens, ...response.data, expiresAt: Date.now() + response.data.expires_in * 1000 };
      const grantedScope = response.data.scope || connection.scope;
      await Connection.updateOne(
        { _id: connection._id },
        { $set: { tokens: encrypt(tokens), ...(grantedScope ? { scope: grantedScope } : {}) } }
      );
    } catch (err) {
      const gErr = err?.response?.data?.error;
      const e = new Error(
        gErr === "invalid_grant"
          ? "Google OAuth refresh token was revoked or expired. Click Reconnect Google."
          : `Failed to refresh Google OAuth token (${gErr || err.message}).`
      );
      e.statusCode = 401;
      throw e;
    }
  }
  return tokens.access_token;
}

module.exports = {
  key,
  encrypt,
  decrypt,
  credentials,
  getRedirectUri,
  getDiagnostics,
  hasWriteScope,
  access,
};
