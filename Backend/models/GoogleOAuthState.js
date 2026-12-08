"use strict";

const mongoose = require("mongoose");
const { DEFAULT_COMPANY_ID, normalizeCompanyId } = require("../utils/company");

/**
 * Single-use OAuth PKCE state records stored independently of GoogleConnection
 * so repeated Connect clicks, multiple tabs, or legacy GoogleConnection indexes
 * never invalidate or block an in-flight OAuth authorization.
 */
const googleOAuthStateSchema = new mongoose.Schema(
  {
    stateHash: { type: String, required: true, unique: true },
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    companyId: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      default: DEFAULT_COMPANY_ID,
      set: (v) => normalizeCompanyId(v, { fallbackDefault: true }),
    },
    verifier: { type: String, required: true, select: false },
    redirectUri: { type: String, required: true },
    frontendOrigin: { type: String, trim: true },
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
  },
  { timestamps: true }
);

module.exports = mongoose.model("GoogleOAuthState", googleOAuthStateSchema);
