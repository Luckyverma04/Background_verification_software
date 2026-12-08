const axios = require("axios");
const Candidate = require("../models/Candidate");


let ocrQueue = Promise.resolve();
function recognize(bytes) {
  const operation = ocrQueue.then(async () => {
    const { createWorker } = require("tesseract.js");
    const worker = await createWorker("eng", 1, { langPath: process.env.TESSERACT_LANG_PATH || require("path").resolve(__dirname, "../ml-service/models/tessdata"), cacheMethod: "none", errorHandler: () => {} });
    try {
      const { data } = await worker.recognize(bytes);
      return { status: data.text.trim() ? "REVIEW_REQUIRED" : "UNUSABLE", text: data.text.slice(0, 20000), confidence: data.confidence };
    } finally { await worker.terminate(); }
  });
  ocrQueue = operation.catch(() => {});
  return operation;
}

async function verifyCandidate(candidateId, reviewer) {
  let stored = await Candidate.findById(candidateId).select("+documentImages +documentGoogleOwner");
  if (!stored) return { status: "MISSING_CANDIDATE", errors: ["Candidate not found"] };
  if (!stored.documentImages && stored.idDocumentUrl && stored.selfieUrl) {
    try {
      const { downloadDocument } = require("./documentDownload.service");
      const [idImage, selfie] = await Promise.all([
        downloadDocument(stored.idDocumentUrl, stored.documentGoogleOwner),
        downloadDocument(stored.selfieUrl, stored.documentGoogleOwner),
      ]);
      const version = require("crypto").randomUUID();
      await Candidate.updateOne({ _id: candidateId, documentVersion: stored.documentVersion,
        idDocumentUrl: stored.idDocumentUrl, selfieUrl: stored.selfieUrl },
        { $set: { documentImages: { idImage, selfie }, documentVersion: version } });
      stored = await Candidate.findById(candidateId).select("+documentImages");
    } catch {
      const error = { status: "UNAVAILABLE", errors: ["Document download failed. Check links and Google access."] };
      await Candidate.updateOne({ _id: candidateId, documentVersion: stored.documentVersion },
        { $set: { documentVerification: error } });
      return error;
    }
  }
  const evidence = stored?.documentImages ? { ...stored.documentImages.toObject(), version: stored.documentVersion } : null;
  if (!evidence) return { status: "MISSING_DOCUMENTS", errors: ["Upload an ID document and selfie"] };
  const body = new FormData();
  body.append("id_document", new Blob([evidence.idImage]), "id.jpg");
  body.append("selfie", new Blob([evidence.selfie]), "selfie.jpg");
  let face;
  try {
    const response = await axios.post((process.env.FACE_SERVICE_URL || "http://127.0.0.1:8002") + "/compare", body, {
      timeout: 60000, maxRedirects: 0, validateStatus: status => [200, 422, 503].includes(status),
    });
    face = { ...response.data, status: response.status === 200 ? (response.data.match ? "MATCH" : "MISMATCH") :
      response.status === 422 ? "UNUSABLE" : "UNAVAILABLE" };
  } catch { face = { status: "UNAVAILABLE", match: false, distance: null, threshold_used: null, face_detected_id: false, face_detected_selfie: false, errors: ["Face service unavailable"] }; }
  let ocr;
  try { ocr = await recognize(evidence.idImage); }
  catch { ocr = { status: "UNAVAILABLE", errors: ["OCR could not decode the image or load the language model"] }; }
  const normalize = value => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (ocr.text) {
    const text = normalize(ocr.text);
    ocr.comparisons = ["fullName", "idNumber"].filter(field => stored[field]).map(field => ({
      field, submitted: stored[field], foundInDocument: text.includes(normalize(stored[field])),
    }));
  }
  const checkedAt = new Date();
  // Saving a new upload updates this version first. Stale inference cannot overwrite it.
  const result = { face: { ...face, checkedAt, checkedBy: reviewer }, ocr: { ...ocr, checkedAt }, version: evidence.version };
  await Candidate.updateOne({ _id: candidateId, documentVersion: evidence.version }, { $set: {
    faceVerification: result.face, documentVerification: result.ocr,
  } });
  return result;
}
module.exports = { verifyCandidate };
