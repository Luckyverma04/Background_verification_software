const router = require("express").Router();
const Connection = require("../models/GoogleConnection");
const google = require("../services/googleOAuth.service");
const axios = require("axios");
const { withCompanyFilter, companyIdOf } = require("../utils/company");

const handleErr = (res, error, fallback) => {
  const status = error?.statusCode || error?.response?.status;
  const code = status >= 400 && status < 500 ? status : status >= 500 ? 502 : 500;
  return res.status(code).json({
    success: false,
    message: error?.message || fallback,
  });
};

router.get("/diagnostics", (req, res) => {
  res.json({ success: true, data: google.getDiagnostics() });
});

router.get("/status", async (req, res) => {
  try {
    const companyId = companyIdOf(req);
    const connection = await Connection.findOne(withCompanyFilter(companyId, { owner: req.user._id }))
      .select("+tokens")
      .lean();
    if (!connection) {
      return res.json({ success: true, data: null });
    }
    const connected = Boolean(connection.tokens);
    delete connection.tokens;
    const writeScopeOk = connected ? google.hasWriteScope(connection.scope) : false;
    connection.connected = connected;
    connection.hasWriteScope = writeScopeOk;
    connection.needsReauth = connected && !writeScopeOk;
    connection.effectiveIntervalMin = google.effectiveIntervalMinFor(connection);
    connection.redirectUri = google.getRedirectUri();
    return res.json({ success: true, data: connection });
  } catch (error) {
    return handleErr(res, error, "Failed to load Google connection status");
  }
});

router.post("/connect", async (req, res) => {
  try {
    const allowedOrigins = (process.env.CORS_ORIGIN || "http://localhost:5173,http://localhost:5174")
      .split(",")
      .map((o) => o.trim().replace(/\/+$/, ""))
      .filter(Boolean);
    const reqOrigin = String(req.headers.origin || "").trim().replace(/\/+$/, "");
    const frontendOrigin = allowedOrigins.includes(reqOrigin) ? reqOrigin : null;
    const url = await google.connect(req.user._id, companyIdOf(req), { frontendOrigin });
    return res.json({
      success: true,
      data: { url, redirectUri: google.getRedirectUri() },
    });
  } catch (error) {
    return handleErr(res, error, "Failed to start Google OAuth connection");
  }
});

router.get("/tabs", async (req, res) => {
  try {
    const companyId = companyIdOf(req);
    const raw = String(req.query.sheetId || "");
    const sheetId = raw.match(/\/spreadsheets\/d\/([\w-]+)/)?.[1] || raw;
    const connection = await Connection.findOne(withCompanyFilter(companyId, { owner: req.user._id })).select("+tokens");
    if (!connection?.tokens || !/^[\w-]+$/.test(sheetId)) {
      return res.status(400).json({ success: false, message: "Connect Google and supply a valid spreadsheet ID or URL" });
    }
    const token = await google.access(connection);
    const response = await axios.get("https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(sheetId), {
      params: { fields: "sheets.properties" },
      headers: { Authorization: "Bearer " + token },
      timeout: 15000,
    });
    return res.json({ success: true, data: response.data.sheets.map((sheet) => sheet.properties) });
  } catch (error) {
    if (error?.response?.status === 404) {
      return res.status(404).json({ success: false, message: "Spreadsheet not found. Check the Sheet URL/ID and sharing access." });
    }
    if (error?.response?.status === 403) {
      const gMsg = error?.response?.data?.error?.message || "Google denied access to this spreadsheet.";
      return res.status(502).json({ success: false, message: `Google Sheets refused access (403): ${gMsg}` });
    }
    return handleErr(res, error, "Failed to load spreadsheet tabs");
  }
});

router.post("/source", async (req, res) => {
  try {
    const companyId = companyIdOf(req);
    const raw = String(req.body.sheetId || "").trim();
    const sheetId = raw.match(/\/spreadsheets\/d\/([\w-]+)/)?.[1] || raw;
    const tab = String(req.body.tab || "").trim();
    const writeBackTab = req.body.writeBackTab !== undefined ? String(req.body.writeBackTab || "").trim() : undefined;

    if (!/^[\w-]+$/.test(sheetId) || !tab || tab.length > 100) {
      return res.status(400).json({ success: false, message: "Valid spreadsheet URL or ID and tab name are required" });
    }
    if (writeBackTab && writeBackTab.length > 100) {
      return res.status(400).json({ success: false, message: "writeBackTab must be 100 characters or fewer" });
    }

    const existing = await Connection.findOne(
      withCompanyFilter(companyId, { owner: req.user._id, tokens: { $type: "string", $ne: "" } })
    ).select("_id sheetId tab writeBackTab autoSync autoVerify autoWriteBack");

    if (!existing) {
      return res.status(409).json({
        success: false,
        code: "GOOGLE_NOT_CONNECTED",
        message: "Connect your Google account first using 'Connect Google' before saving a Google Sheet source.",
      });
    }

    const alreadyConfigured = existing.sheetId === sheetId && existing.tab === tab;

    const update = {
      sheetId,
      tab,
      autoSync: req.body.autoSync === true,
      nextSync: req.body.autoSync === true ? new Date() : null,
      error: null,
    };
    if (writeBackTab !== undefined) update.writeBackTab = writeBackTab || "";
    if (req.body.autoVerify !== undefined) update.autoVerify = req.body.autoVerify === true;
    if (req.body.autoWriteBack !== undefined) update.autoWriteBack = req.body.autoWriteBack === true;
    if (req.body.pollIntervalMin !== undefined) {
      const pm = Number(req.body.pollIntervalMin);
      update.pollIntervalMin = Number.isFinite(pm) && pm > 0 ? Math.min(Math.max(pm, 0.25), 1440) : null;
    }

    const updated = await Connection.findOneAndUpdate(
      { _id: existing._id },
      { $set: update },
      { returnDocument: "after" }
    ).lean();

    delete updated.tokens;
    delete updated.stateHash;
    delete updated.verifier;

    return res.json({
      success: true,
      reused: alreadyConfigured,
      message: alreadyConfigured ? "Existing Google Sheet source updated." : "Google Sheet source saved.",
      data: {
        ...updated,
        connected: true,
        effectiveIntervalMin: google.effectiveIntervalMinFor(updated),
      },
    });
  } catch (error) {
    return handleErr(res, error, "Failed to save Google Sheet source");
  }
});

router.patch("/auto-sync", async (req, res) => {
  try {
    const data = await google.setAutoSyncConfig({
      owner: req.user._id,
      companyId: companyIdOf(req),
      autoSync: req.body.autoSync,
      autoVerify: req.body.autoVerify,
      autoWriteBack: req.body.autoWriteBack,
      pollIntervalMin: req.body.pollIntervalMin,
    });
    return res.json({ success: true, data });
  } catch (error) {
    return handleErr(res, error, "Failed to update auto-sync settings");
  }
});

router.post("/sync", async (req, res) => {
  try {
    return res.json({ success: true, data: await google.sync(req.user._id, companyIdOf(req), req.user) });
  } catch (error) {
    return handleErr(res, error, "Google Sheet sync failed");
  }
});

router.delete("/", async (req, res) => {
  try {
    await Connection.deleteOne(withCompanyFilter(companyIdOf(req), { owner: req.user._id }));
    return res.json({ success: true, message: "Google account disconnected" });
  } catch (error) {
    return handleErr(res, error, "Failed to disconnect Google account");
  }
});

module.exports = router;
