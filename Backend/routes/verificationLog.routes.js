const express = require("express");

const {
  createLog,
  getLogsByRun,
  getLogsByCandidate,
  getLogById,
} = require("../controllers/verificationLog.controller");

const router = express.Router();

// ==========================================
// CREATE VERIFICATION LOG
// POST /api/verification-logs
// ==========================================
router.post("/", createLog);

// ==========================================
// GET LOGS BY BGV RUN
// GET /api/verification-logs/run/:bgvRunId
// ==========================================
router.get("/run/:bgvRunId", getLogsByRun);

// ==========================================
// GET LOGS BY CANDIDATE
// GET /api/verification-logs/candidate/:candidateId
// ==========================================
router.get("/candidate/:candidateId", getLogsByCandidate);

// ==========================================
// GET LOG BY ID
// GET /api/verification-logs/:id
// ==========================================
router.get("/:id", getLogById);

module.exports = router;