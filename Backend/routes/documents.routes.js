const express = require("express");
const crypto = require("crypto");
const Candidate = require("../models/Candidate");

const upload = require("../middleware/upload.middleware");
const { isValidId } = require("../utils/http");
const { withCompanyFilter, companyIdOf } = require("../utils/company");
const { verifyCandidate } = require("../services/documentVerification.service");
const router = express.Router();
router.post("/batch", async (req, res) => {
  if (!Array.isArray(req.body?.candidateIds)) return res.status(400).json({ message: "candidateIds must be an array" });
  const ids = [...new Set(req.body.candidateIds)];
  if (!ids.length || ids.length > 25 || !ids.every(isValidId)) return res.status(400).json({ message: "Supply 1–25 valid candidate IDs" });
  const companyId = companyIdOf(req);
  const allowed = new Set(
    (await Candidate.find(withCompanyFilter(companyId, { _id: { $in: ids } })).select("_id").lean()).map((c) => String(c._id))
  );
  const results = [];
  for (const id of ids) {
    if (!allowed.has(String(id))) {
      results.push({ candidateId: id, result: { status: "MISSING_CANDIDATE", errors: ["Candidate not found"] } });
      continue;
    }
    try { results.push({ candidateId: id, result: await verifyCandidate(id, req.user._id) }); }
    catch { results.push({ candidateId: id, result: { status: "UNAVAILABLE", errors: ["Verification failed. Retry this candidate."] } }); }
  }
  res.json({ success: true, data: results });
});
router.post("/:id", upload.fields([{ name: "id_document", maxCount: 1 }, { name: "selfie", maxCount: 1 }]), async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ message: "Invalid candidate ID" });
  const candidate = await Candidate.findOne(withCompanyFilter(companyIdOf(req), { _id: req.params.id }));
  if (!candidate) return res.status(404).json({ message: "Candidate not found" });
  const idImage = req.files?.id_document?.[0]?.buffer;
  const selfie = req.files?.selfie?.[0]?.buffer;
  if (!idImage || !selfie) return res.status(400).json({ message: "ID image and selfie are required" });
  const version = crypto.randomUUID();
  await Candidate.updateOne({ _id: candidate._id }, { $set: { documentVersion: version, documentImages: { idImage, selfie }, faceVerification: null, documentVerification: null } });
  res.json({ success: true, data: await verifyCandidate(candidate._id, req.user._id) });
});
router.get("/:id/image/:kind", async (req, res) => {
  if (!isValidId(req.params.id) || !["id", "selfie"].includes(req.params.kind)) return res.sendStatus(400);
  const candidate = await Candidate.findOne(withCompanyFilter(companyIdOf(req), { _id: req.params.id })).select("+documentImages");
  const bytes = candidate?.documentImages?.[req.params.kind === "id" ? "idImage" : "selfie"];
  if (!bytes) return res.sendStatus(404);
  res.set("Cache-Control", "private, no-store").type("application/octet-stream").send(bytes);
});
router.get("/:id/export", async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ message: "Invalid candidate ID" });
  const candidate = await Candidate.findOne(withCompanyFilter(companyIdOf(req), { _id: req.params.id })).lean();
  if (!candidate) return res.status(404).json({ message: "Candidate not found" });
  await require("../services/candidateExport.service").exportCandidate(candidate, req.query.format, res);
});
module.exports = router;
