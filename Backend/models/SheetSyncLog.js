"use strict";

const mongoose = require("mongoose");
const { DEFAULT_COMPANY_ID, normalizeCompanyId } = require("../utils/company");

const rowEventSchema = new mongoose.Schema(
  {
    rowNumber: { type: Number },
    jobId: { type: String, trim: true },
    candidateId: { type: mongoose.Schema.Types.ObjectId, ref: "Candidate" },
    candidateName: { type: String, trim: true },
    email: { type: String, trim: true },
    outcome: {
      type: String,
      enum: ["IMPORTED", "UPDATED", "DUPLICATE_LINKED", "SKIPPED", "FAILED", "WARNING"],
      required: true,
    },
    reason: { type: String, trim: true },
    errors: { type: [String], default: [] },
  },
  { _id: false, suppressReservedKeysWarning: true }
);

const sheetSyncLogSchema = new mongoose.Schema(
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
    sheetId: { type: String, required: true, trim: true },
    tab: { type: String, trim: true },
    triggerType: {
      type: String,
      enum: ["MANUAL", "OAUTH_SYNC", "POLL"],
      default: "MANUAL",
    },
    triggeredBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    triggeredByLabel: { type: String, trim: true },
    status: {
      type: String,
      enum: ["RUNNING", "COMPLETED", "FAILED"],
      default: "RUNNING",
    },
    startedAt: { type: Date, default: Date.now },
    finishedAt: { type: Date },
    totalRows: { type: Number, default: 0 },
    importedCount: { type: Number, default: 0 },
    updatedCount: { type: Number, default: 0 },
    skippedDuplicateCount: { type: Number, default: 0 },
    alreadyImportedCount: { type: Number, default: 0 },
    failedCount: { type: Number, default: 0 },
    queuedCount: { type: Number, default: 0 },
    error: { type: String, trim: true },
    rowEvents: { type: [rowEventSchema], default: [] },
  },
  { timestamps: true }
);

sheetSyncLogSchema.index({ companyId: 1, startedAt: -1 });
sheetSyncLogSchema.index({ companyId: 1, sheetId: 1, startedAt: -1 });

module.exports = mongoose.model("SheetSyncLog", sheetSyncLogSchema);
