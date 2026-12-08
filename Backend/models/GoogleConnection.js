const mongoose = require("mongoose");
const { DEFAULT_COMPANY_ID, normalizeCompanyId } = require("../utils/company");

const googleConnectionSchema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, required: true },
  companyId: {
    type: String,
    required: true,
    trim: true,
    uppercase: true,
    default: DEFAULT_COMPANY_ID,
    set: (v) => normalizeCompanyId(v, { fallbackDefault: true }),
    index: true,
  },
  tokens: { type: String, select: false },
  scope: String,
  stateHash: { type: String, select: false },
  verifier: { type: String, select: false },
  stateExpires: Date,
  sheetId: String,
  tab: String,
  writeBackTab: String,
  autoSync: { type: Boolean, default: false },
  autoVerify: { type: Boolean, default: false },
  autoWriteBack: { type: Boolean, default: false },
  pollIntervalMin: { type: Number, default: null },
  nextSync: Date,
  leaseUntil: Date,
  lastSync: Date,
  error: String,
}, { timestamps: true });

googleConnectionSchema.index({ owner: 1, companyId: 1 }, { unique: true });

module.exports = mongoose.model("GoogleConnection", googleConnectionSchema);
