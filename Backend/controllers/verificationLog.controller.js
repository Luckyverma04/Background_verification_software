const mongoose = require("mongoose");

const {
  createVerificationLog,
  getVerificationLogsByRun,
  getVerificationLogsByCandidate,
  getRecentVerificationLogs,
  getVerificationLogById,
} = require("../services/verificationLog.service");
const { companyIdOf } = require("../utils/company");

// ==========================================
// CREATE VERIFICATION LOG
// POST /api/verification-logs
// ==========================================
const createLog = async (req, res) => {
  try {
    const {
      bgvRun,
      candidate,
      action,
      previousStatus,
      newStatus,
      description,
      performedBy,
      metadata,
    } = req.body;

    const log = await createVerificationLog({
      companyId: companyIdOf(req),
      bgvRun,
      candidate,
      action,
      previousStatus,
      newStatus,
      description,
      performedBy: req.user?._id || performedBy,
      metadata,
    });

    return res.status(201).json({
      success: true,
      message: "Verification log created successfully",
      data: log,
    });
  } catch (error) {
    console.error("Create verification log error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to create verification log",
      error: error.message,
    });
  }
};

// ==========================================
// GET LOGS BY BGV RUN
// GET /api/verification-logs/run/:bgvRunId
// ==========================================
const getLogsByRun = async (req, res) => {
  try {
    const { bgvRunId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(bgvRunId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid BGV run ID",
      });
    }

    const logs = await getVerificationLogsByRun(bgvRunId, companyIdOf(req));

    return res.status(200).json({
      success: true,
      count: logs.length,
      data: logs,
    });
  } catch (error) {
    console.error("Get verification logs error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to fetch verification logs",
      error: error.message,
    });
  }
};

// ==========================================
// GET LOGS BY CANDIDATE
// GET /api/verification-logs/candidate/:candidateId
// ==========================================
const getLogsByCandidate = async (req, res) => {
  try {
    const { candidateId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(candidateId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid candidate ID",
      });
    }

    const logs = await getVerificationLogsByCandidate(candidateId, companyIdOf(req));

    return res.status(200).json({
      success: true,
      count: logs.length,
      data: logs,
    });
  } catch (error) {
    console.error("Get candidate verification logs error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to fetch verification logs",
      error: error.message,
    });
  }
};

// ==========================================
// GET LOG BY ID
// GET /api/verification-logs/:id
// ==========================================
const getLogById = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid verification log ID",
      });
    }

    const log = await getVerificationLogById(id, companyIdOf(req));

    if (!log) {
      return res.status(404).json({
        success: false,
        message: "Verification log not found",
      });
    }

    return res.status(200).json({
      success: true,
      data: log,
    });
  } catch (error) {
    console.error("Get verification log error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to fetch verification log",
      error: error.message,
    });
  }
};

const getRecentLogs = async (req, res) => {
  try {
    const logs = await getRecentVerificationLogs(companyIdOf(req), {
      limit: req.query.limit,
      action: req.query.action,
    });
    return res.status(200).json({
      success: true,
      count: logs.length,
      data: logs,
    });
  } catch (error) {
    console.error("Get recent verification logs error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch recent verification logs",
      error: error.message,
    });
  }
};

module.exports = {
  createLog,
  getLogsByRun,
  getLogsByCandidate,
  getRecentLogs,
  getLogById,
};