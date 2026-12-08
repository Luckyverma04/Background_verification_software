const mongoose = require("mongoose");
const { DEFAULT_COMPANY_ID, normalizeCompanyId } = require("../utils/company");

const ROLES = ["ADMIN", "REVIEWER"];

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
    },
    companyId: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      default: DEFAULT_COMPANY_ID,
      set: (v) => normalizeCompanyId(v, { fallbackDefault: true }),
      index: true,
    },
    companyIds: {
      type: [String],
      default: [],
      set: (arr) =>
        Array.isArray(arr)
          ? [...new Set(arr.map((v) => normalizeCompanyId(v)).filter(Boolean))]
          : [],
    },
    isSuperAdmin: { type: Boolean, default: false },
    // scrypt hash, never returned by the API (see toSafeJSON)
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ROLES, default: "REVIEWER" },
    active: { type: Boolean, default: true },
    lastLoginAt: { type: Date, default: null },
    // bumped on password change / deactivation so older tokens stop working
    tokenVersion: { type: Number, default: 0 },
  },
  { timestamps: true }
);

userSchema.index({ email: 1, companyId: 1 }, { unique: true });

userSchema.methods.hasCompanyAccess = function hasCompanyAccess(targetCompanyId) {
  const cid = normalizeCompanyId(targetCompanyId, { fallbackDefault: true });
  if (this.isSuperAdmin) return true;
  if (normalizeCompanyId(this.companyId, { fallbackDefault: true }) === cid) return true;
  return (
    Array.isArray(this.companyIds) &&
    this.companyIds.some((c) => normalizeCompanyId(c) === cid)
  );
};

userSchema.methods.accessibleCompanies = function accessibleCompanies() {
  const list = [
    normalizeCompanyId(this.companyId, { fallbackDefault: true }),
    ...(Array.isArray(this.companyIds) ? this.companyIds.map((c) => normalizeCompanyId(c)).filter(Boolean) : []),
  ];
  return [...new Set(list)];
};

userSchema.methods.toSafeJSON = function toSafeJSON(activeCompanyId) {
  const homeCompanyId = normalizeCompanyId(this.companyId, { fallbackDefault: true });
  const active = activeCompanyId
    ? normalizeCompanyId(activeCompanyId, { fallbackDefault: true })
    : homeCompanyId;
  return {
    _id: this._id,
    name: this.name,
    email: this.email,
    companyId: active,
    homeCompanyId,
    companyIds: this.accessibleCompanies(),
    isSuperAdmin: Boolean(this.isSuperAdmin),
    role: this.role,
    active: this.active,
    lastLoginAt: this.lastLoginAt,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

const User = mongoose.model("User", userSchema);

module.exports = User;
module.exports.ROLES = ROLES;
