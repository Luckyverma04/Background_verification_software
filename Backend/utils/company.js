"use strict";

const DEFAULT_COMPANY_ID =
  String(process.env.DEFAULT_COMPANY_ID || "DEFAULT")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "DEFAULT";

/**
 * Normalize any user-supplied or stored company identifier into a consistent
 * uppercase slug (e.g. " Acme Corp " -> "ACME-CORP").
 */
const normalizeCompanyId = (value, { fallbackDefault = false } = {}) => {
  const raw = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (!raw) return fallbackDefault ? DEFAULT_COMPANY_ID : "";
  return raw;
};

/**
 * Build a MongoDB query clause scoping records to a specific companyId.
 * Legacy documents without companyId belong only to DEFAULT_COMPANY_ID.
 */
const matchCompany = (companyId) => {
  const cid = normalizeCompanyId(companyId, { fallbackDefault: true });
  if (cid === DEFAULT_COMPANY_ID) {
    return {
      $or: [
        { companyId: cid },
        { companyId: { $exists: false } },
        { companyId: null },
      ],
    };
  }
  return { companyId: cid };
};

/**
 * Merge a company scope clause into an arbitrary Mongoose filter safely even
 * when the caller already uses `$or` or `$and`.
 */
const withCompanyFilter = (companyId, filter = {}) => {
  const scope = matchCompany(companyId);
  if (!filter || Object.keys(filter).length === 0) return scope;
  if (filter.$or || filter.$and) {
    const { $and, ...rest } = filter;
    const clauses = [scope];
    if (Object.keys(rest).length) clauses.push(rest);
    if (Array.isArray($and)) clauses.push(...$and);
    return { $and: clauses };
  }
  return { ...filter, ...scope };
};

const belongsToCompany = (doc, companyId) => {
  if (!doc) return false;
  const docCid = normalizeCompanyId(doc.companyId, { fallbackDefault: true });
  const reqCid = normalizeCompanyId(companyId, { fallbackDefault: true });
  return docCid === reqCid;
};

const companyIdOf = (reqOrDoc) =>
  normalizeCompanyId(
    reqOrDoc?.companyId || reqOrDoc?.user?.companyId,
    { fallbackDefault: true }
  );

module.exports = {
  DEFAULT_COMPANY_ID,
  normalizeCompanyId,
  matchCompany,
  withCompanyFilter,
  belongsToCompany,
  companyIdOf,
};
