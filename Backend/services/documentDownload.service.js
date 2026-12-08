const axios = require("axios");
const { safeRequest } = require("./safeRemote.service");
async function downloadDocument(value, owner) {
  const url = new URL(value);
  if (url.hostname === "drive.google.com") {
    const fileId = url.pathname.match(/\/file\/d\/([\w-]+)/)?.[1] || url.searchParams.get("id");
    if (!fileId || !/^[\w-]+$/.test(fileId) || !owner) throw new Error("A connected Google account is required for the Drive document");
    const connection = await require("../models/GoogleConnection").findOne({ owner }).select("+tokens");
    if (!connection?.tokens) throw new Error("Reconnect the Google account");
    const token = await require("./googleOAuth.service").access(connection);
    const response = await axios.get("https://www.googleapis.com/drive/v3/files/" + fileId, {
      params: { alt: "media" }, headers: { Authorization: "Bearer " + token },
      responseType: "arraybuffer", maxContentLength: 5 * 1024 * 1024, maxRedirects: 0, timeout: 20000,
    });
    return Buffer.from(response.data);
  }
  const response = await safeRequest(value, { responseType: "arraybuffer", timeout: 20000 });
  return Buffer.from(response.data);
}
module.exports = { downloadDocument };
