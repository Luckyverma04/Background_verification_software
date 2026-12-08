const mongoose = require("mongoose");
const { DEFAULT_COMPANY_ID, normalizeCompanyId } = require("../utils/company");

// One document per (companyId, spreadsheet): when it was last read, so "last successful
// sync" survives a restart.
const sheetSyncStateSchema = new mongoose.Schema(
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
    sheetId: { type: String, required: true },
    tab: String,
    lastAttemptAt: Date,
    lastSuccessAt: Date,
    lastError: String,
    lastSummary: mongoose.Schema.Types.Mixed,
  },
  { timestamps: true }
);

sheetSyncStateSchema.index({ companyId: 1, sheetId: 1 }, { unique: true });

module.exports = mongoose.model("SheetSyncState", sheetSyncStateSchema);
