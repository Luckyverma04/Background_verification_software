const express = require("express");

const {
  createCandidate,
  getAllCandidates,
  getCandidateById,
  updateCandidate,
  deleteCandidate,
  reviewCandidate,
  pushCandidateToSheet,
} = require("../controllers/candidate.controller");

const { requireRole } = require("../middleware/auth.middleware");

const router = express.Router();

// CREATE
router.post("/", createCandidate);

// GET ALL
router.get("/", getAllCandidates);

// GET ONE
router.get("/:id", getCandidateById);

// UPDATE
router.patch("/:id", updateCandidate);

// MANUAL REVIEWER OVERRIDE
router.post("/:id/review", reviewCandidate);

// PUSH STATUS TO GOOGLE SHEETS
router.post("/:id/push-sheet", pushCandidateToSheet);

// DELETE
router.delete("/:id", requireRole("ADMIN"), deleteCandidate);

module.exports = router;