const router = require("express").Router();
const Connection = require("../models/GoogleConnection");
const google = require("../services/googleOAuth.service");
const axios = require("axios");
router.get("/status", async (req, res) => {
  const connection = await Connection.findOne({ owner: req.user._id }).select("+tokens").lean();
  if (connection) { connection.connected = Boolean(connection.tokens); delete connection.tokens; }
  res.json({ success: true, data: connection || null });
});
router.post("/connect", async (req, res) => {
  res.json({ success: true, data: { url: await google.connect(req.user._id) } });
});
router.get("/tabs", async (req, res) => {
  const connection = await Connection.findOne({ owner: req.user._id }).select("+tokens");
  if (!connection?.tokens || !/^[\w-]+$/.test(String(req.query.sheetId))) return res.status(400).json({ message: "Connect Google and supply a spreadsheet ID" });
  const token = await google.access(connection);
  const response = await axios.get("https://sheets.googleapis.com/v4/spreadsheets/" + req.query.sheetId,
    { params: { fields: "sheets.properties" }, headers: { Authorization: "Bearer " + token }, timeout: 15000 });
  res.json({ success: true, data: response.data.sheets.map(sheet => sheet.properties) });
});
router.post("/source", async (req, res) => {
  const raw = String(req.body.sheetId || "");
  const sheetId = raw.match(/\/spreadsheets\/d\/([\w-]+)/)?.[1] || raw;
  const tab = String(req.body.tab || "").trim();
  if (!/^[\w-]+$/.test(sheetId) || !tab || tab.length > 100) return res.status(400).json({ message: "Valid spreadsheet ID and tab required" });
  const result = await Connection.updateOne({ owner: req.user._id, tokens: { $exists: true } }, { $set: {
    sheetId, tab, autoSync: req.body.autoSync === true, nextSync: new Date(),
  } });
  if (!result.matchedCount) return res.status(409).json({ message: "Connect Google first" });
  res.json({ success: true });
});
router.post("/sync", async (req, res) => res.json({ success: true, data: await google.sync(req.user._id) }));
router.delete("/", async (req, res) => {
  await Connection.deleteOne({ owner: req.user._id });
  res.json({ success: true });
});
module.exports = router;
