const crypto = require("crypto");
const axios = require("axios");
const Connection = require("../models/GoogleConnection");
const sheet = require("./sheetImport.service");
function key() {
  const value = Buffer.from(process.env.GOOGLE_TOKEN_KEY || "", "hex");
  if (value.length !== 32) throw new Error("GOOGLE_TOKEN_KEY must contain 64 hex characters");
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
const hash = value => crypto.createHash("sha256").update(value).digest("hex");
const credentials = () => ({
  client_id: process.env.GOOGLE_CLIENT_ID,
  client_secret: process.env.GOOGLE_CLIENT_SECRET,
  redirect_uri: process.env.GOOGLE_REDIRECT_URI,
});
async function connect(owner) {
  key();
  const config = credentials();
  if (!Object.values(config).every(Boolean)) throw new Error("Configure Google OAuth credentials first");
  const state = crypto.randomBytes(32).toString("base64url");
  const verifier = crypto.randomBytes(48).toString("base64url");
  await Connection.findOneAndUpdate({ owner }, { $set: {
    stateHash: hash(state), verifier: encrypt(verifier), stateExpires: new Date(Date.now() + 600000),
  } }, { upsert: true });
  const query = new URLSearchParams({
    client_id: config.client_id, redirect_uri: config.redirect_uri,
    response_type: "code", access_type: "offline", prompt: "consent",
    scope: "https://www.googleapis.com/auth/spreadsheets.readonly https://www.googleapis.com/auth/drive.readonly",
    state, code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  return "https://accounts.google.com/o/oauth2/v2/auth?" + query;
}
async function callback(code, state) {
  const connection = await Connection.findOneAndUpdate({
    stateHash: hash(state), stateExpires: { $gt: new Date() },
  }, { $unset: { stateHash: 1, stateExpires: 1 } }).select("+verifier +tokens");
  if (!connection) throw new Error("Expired or invalid OAuth state");
  const response = await axios.post("https://oauth2.googleapis.com/token", new URLSearchParams({
    ...credentials(), code, code_verifier: decrypt(connection.verifier), grant_type: "authorization_code",
  }), { timeout: 15000 });
  const previous = connection.tokens ? decrypt(connection.tokens) : {};
  const tokens = { ...previous, ...response.data, expiresAt: Date.now() + response.data.expires_in * 1000 };
  if (!tokens.refresh_token) throw new Error("Google did not issue a refresh token. Reconnect with consent");
  await Connection.updateOne({ _id: connection._id }, { $set: { tokens: encrypt(tokens) }, $unset: { verifier: 1, error: 1 } });
}
async function access(connection) {
  let tokens = decrypt(connection.tokens);
  if (tokens.expiresAt < Date.now() + 60000) {
    const response = await axios.post("https://oauth2.googleapis.com/token", new URLSearchParams({
      ...credentials(), refresh_token: tokens.refresh_token, grant_type: "refresh_token",
    }), { timeout: 15000 });
    tokens = { ...tokens, ...response.data, expiresAt: Date.now() + response.data.expires_in * 1000 };
    await Connection.updateOne({ _id: connection._id }, { $set: { tokens: encrypt(tokens) } });
  }
  return tokens.access_token;
}
async function sync(owner) {
  const connection = await Connection.findOneAndUpdate({ owner, tokens: { $exists: true },
    $or: [{ leaseUntil: { $lt: new Date() } }, { leaseUntil: null }],
  }, { $set: { leaseUntil: new Date(Date.now() + 300000) } }, { new: true }).select("+tokens");
  if (!connection) throw new Error("Connect Google first or wait for the current sync");
  try {
    if (!connection.sheetId || !connection.tab) throw new Error("Choose a spreadsheet and tab");
    const token = await access(connection);
    const range = "'" + connection.tab.replace(/'/g, "''") + "'";
    const response = await axios.get("https://sheets.googleapis.com/v4/spreadsheets/" +
      encodeURIComponent(connection.sheetId) + "/values/" + encodeURIComponent(range),
    { headers: { Authorization: "Bearer " + token }, timeout: 20000, maxContentLength: 10 * 1024 * 1024 });
    const result = await sheet.syncFromSheet({ rows: response.data.values || [], tab: connection.tab,
      sourceId: connection.sheetId });
    await require("../models/Candidate").updateMany({
      "sheetSource.spreadsheetId": connection.sheetId,
      "sheetSource.tab": connection.tab,
    }, { $set: { documentGoogleOwner: owner } });
    await Connection.updateOne({ _id: connection._id }, { $set: { lastSync: new Date(), error: null } });
    return result;
  } catch (error) {
    await Connection.updateOne({ _id: connection._id }, { $set: { error: "Sync failed. Check Google consent, sheet access and tab name." } });
    throw error;
  } finally {
    await Connection.updateOne({ _id: connection._id }, { $unset: { leaseUntil: 1 }, $set: { nextSync: new Date(Date.now() + 300000) } });
  }
}
function startPolling() {
  const timer = setInterval(async () => {
    try {
      const connections = await Connection.find({ autoSync: true, nextSync: { $lte: new Date() } }).select("owner");
      for (const connection of connections) {
        try { await sync(connection.owner); } catch { /* recorded on the connection */ }
      }
    } catch { /* retry on the next tick after database recovery */ }
  }, 60000);
  timer.unref();
  return timer;
}
module.exports = { connect, callback, sync, startPolling, access };
