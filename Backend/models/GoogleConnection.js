const mongoose = require("mongoose");
module.exports = mongoose.model("GoogleConnection", new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, unique: true, required: true },
  tokens: { type: String, select: false },
  stateHash: { type: String, select: false },
  verifier: { type: String, select: false },
  stateExpires: Date,
  sheetId: String,
  tab: String,
  autoSync: { type: Boolean, default: false },
  nextSync: Date,
  leaseUntil: Date,
  lastSync: Date,
  error: String,
}, { timestamps: true }));
