"use strict";

const mongoose = require("mongoose");
const { DEFAULT_COMPANY_ID, normalizeCompanyId } = require("../utils/company");

const stepSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["PENDING", "RUNNING", "COMPLETED", "SKIPPED", "FAILED"],
      default: "PENDING",
    },
    message: { type: String, trim: true },
    updatedAt: { type: Date },
  },
  { _id: false }
);

const verificationJobSchema = new mongoose.Schema(
  {
    companyId: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      default: DEFAULT_COMPANY_ID,
      set: (v) => normalizeCompanyId(v, { fallbackDefault: true }),
      index: true,
    },
    candidate: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Candidate",
      required: true,
      index: true,
    },
    bgvRun: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BgvRun",
    },
    syncLog: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SheetSyncLog",
    },
    sequenceNumber: { type: Number, index: true },
    rowNumber: { type: Number },
    jobId: { type: String, trim: true },
    jobType: {
      type: String,
      enum: ["POST_IMPORT_VERIFICATION", "DOCUMENT_CHECK", "BGV_RUN"],
      default: "POST_IMPORT_VERIFICATION",
    },
    status: {
      type: String,
      enum: ["PENDING", "RUNNING", "COMPLETED", "FAILED"],
      default: "PENDING",
      index: true,
    },
    runDocumentCheck: { type: Boolean, default: true },
    runFaceCheck: { type: Boolean, default: true },
    runBgvSearch: { type: Boolean, default: false },
    steps: {
      documentCheck: { type: stepSchema, default: () => ({ status: "PENDING" }) },
      faceVerification: { type: stepSchema, default: () => ({ status: "PENDING" }) },
      bgvRun: { type: stepSchema, default: () => ({ status: "PENDING" }) },
      sheetWriteBack: { type: stepSchema, default: () => ({ status: "PENDING" }) },
    },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 3 },
    nextRunAt: { type: Date, default: Date.now, index: true },
    startedAt: { type: Date },
    completedAt: { type: Date },
    lastError: { type: String, trim: true },
    idempotencyKey: { type: String, trim: true },
  },
  { timestamps: true }
);

verificationJobSchema.index({ companyId: 1, status: 1, nextRunAt: 1 });
verificationJobSchema.index({ status: 1, nextRunAt: 1 });
verificationJobSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model("VerificationJob", verificationJobSchema);
