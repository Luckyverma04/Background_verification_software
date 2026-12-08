const express = require("express");
const axios = require("axios");
const upload = require("../middleware/upload.middleware");

const Candidate = require("../models/Candidate");
const { isValidId } = require("../utils/http");
const { withCompanyFilter, companyIdOf } = require("../utils/company");
const router = express.Router();
const fields = [{ name: "id_document", maxCount: 1 }, { name: "selfie", maxCount: 1 }];
router.post(["/", "/candidate/:candidateId"], upload.fields(fields), async (req, res) => {
  const candidateId = req.params.candidateId;
  if (candidateId && !isValidId(candidateId)) return res.status(400).json({ errors: ["Invalid candidate ID"] });
  if (candidateId && !await Candidate.exists(withCompanyFilter(companyIdOf(req), { _id: candidateId }))) return res.status(404).json({ errors: ["Candidate not found"] });
  const startedAt = new Date();
  const save = async (result) => {
    if (candidateId) await Candidate.updateOne({ _id: candidateId, $or: [{ "faceVerification.startedAt": { $lte: startedAt } }, { "faceVerification.startedAt": { $exists: false } }] }, { $set: { faceVerification: { ...result, startedAt, checkedAt: new Date(), checkedBy: req.user._id } } });
    return result;
  };
  const body = new FormData();
  for (const { name } of fields) {
    const image = req.files?.[name]?.[0];
    if (!image) return res.status(400).json({ errors: [`Missing ${name}`] });
    body.append(name, new Blob([image.buffer], { type: image.mimetype }), name);
  }
  try {
    const base = process.env.FACE_SERVICE_URL || "http://127.0.0.1:8002";
    const response = await axios.post(`${base}/compare`, body, {
      timeout: 60000, maxRedirects: 0, validateStatus: status => [200, 422, 503].includes(status),
    });
    const status = response.status === 200 ? (response.data.match ? "MATCH" : "MISMATCH") : response.status === 422 ? "UNUSABLE" : "UNAVAILABLE";
    return res.status(response.status).json(await save({ ...response.data, status }));
  } catch {
    return res.status(503).json(await save({ match: false, distance: null, threshold_used: null, face_detected_id: false, face_detected_selfie: false, status: "UNAVAILABLE", errors: ["Face comparison service unavailable"] }));
  }
});
module.exports = router;
