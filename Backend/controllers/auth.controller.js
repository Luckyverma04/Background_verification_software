const User = require("../models/User");
const Candidate = require("../models/Candidate");
const { ROLES } = require("../models/User");
const { signToken } = require("../middleware/auth.middleware");
const { hashPassword, verifyPassword, passwordProblem } = require("../utils/password");
const { sendError, isValidId } = require("../utils/http");
const {
  DEFAULT_COMPANY_ID,
  normalizeCompanyId,
  withCompanyFilter,
  belongsToCompany,
} = require("../utils/company");

const clean = (v) => (typeof v === "string" ? v.trim() : "");
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// A fixed hash so a login for an unknown e-mail costs the same time as a real one
let dummyHash = null;
const getDummyHash = async () => (dummyHash ||= await hashPassword("not-a-real-password"));

// POST /api/auth/login  { email, password, companyId? }
const login = async (req, res, next) => {
  try {
    const email = clean(req.body?.email).toLowerCase();
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const rawCompanyId = req.body?.companyId;
    const hasCompanyInput = rawCompanyId !== undefined && clean(String(rawCompanyId)) !== "";
    const requestedCid = hasCompanyInput ? normalizeCompanyId(rawCompanyId) : "";

    if (!email || !password) {
      return sendError(res, 400, "Email and password are required");
    }
    if (hasCompanyInput && !requestedCid) {
      return sendError(res, 400, "Company ID must contain letters or numbers");
    }

    let user = null;
    let activeCompanyId = DEFAULT_COMPANY_ID;

    if (hasCompanyInput) {
      user =
        (await User.findOne({ email, companyId: requestedCid }).select("+passwordHash")) ||
        (await User.findOne({
          email,
          $or: [{ companyIds: requestedCid }, { isSuperAdmin: true }],
        }).select("+passwordHash"));
      activeCompanyId = requestedCid;
    } else {
      const candidates = await User.find({ email }).select("+passwordHash").limit(10);
      if (candidates.length === 1) {
        user = candidates[0];
        activeCompanyId = normalizeCompanyId(user.companyId, { fallbackDefault: true });
      } else if (candidates.length > 1) {
        user = candidates.find((u) => u.companyId === DEFAULT_COMPANY_ID) || null;
        if (!user) {
          return sendError(res, 400, "Company ID is required to sign in to this account");
        }
        activeCompanyId = DEFAULT_COMPANY_ID;
      }
    }

    const ok = await verifyPassword(password, user ? user.passwordHash : await getDummyHash());

    if (!user || !ok || !user.active || (hasCompanyInput && !user.hasCompanyAccess(activeCompanyId))) {
      return sendError(res, 401, "Wrong email or password");
    }

    user.lastLoginAt = new Date();
    await user.save();

    return res.status(200).json({
      success: true,
      data: {
        token: signToken(user, activeCompanyId),
        user: user.toSafeJSON(activeCompanyId),
      },
    });
  } catch (error) {
    return next(error);
  }
};

// POST /api/auth/signup  { name, email, password, companyId }
const signup = async (req, res, next) => {
  try {
    if (String(process.env.ALLOW_SIGNUP || "true").toLowerCase() === "false") {
      return sendError(res, 403, "Self-service signup is disabled. Ask an administrator to add you.");
    }

    const name = clean(req.body?.name);
    const email = clean(req.body?.email).toLowerCase();
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const rawCompanyId = clean(req.body?.companyId);
    const companyId = rawCompanyId ? normalizeCompanyId(rawCompanyId) : DEFAULT_COMPANY_ID;

    if (!name) return sendError(res, 400, "Name is required");
    if (!EMAIL_RE.test(email)) return sendError(res, 400, "A valid email is required");
    if (!companyId || companyId.length < 2) {
      return sendError(res, 400, "A valid Company ID (min 2 characters) is required");
    }
    const problem = passwordProblem(password);
    if (problem) return sendError(res, 400, problem);

    if (await User.exists({ email, companyId })) {
      return sendError(res, 409, "A user with this email already exists in this company");
    }

    const existingInCompany = await User.countDocuments({ companyId });
    const role = companyId !== DEFAULT_COMPANY_ID && existingInCompany === 0 ? "ADMIN" : "REVIEWER";

    const user = await User.create({
      name,
      email,
      companyId,
      role,
      passwordHash: await hashPassword(password),
    });

    return res.status(201).json({
      success: true,
      data: {
        token: signToken(user, companyId),
        user: user.toSafeJSON(companyId),
      },
    });
  } catch (error) {
    if (error?.code === 11000) {
      return sendError(res, 409, "A user with this email already exists in this company");
    }
    return next(error);
  }
};

// GET /api/auth/me
const me = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return sendError(res, 401, "Login required");
    return res.status(200).json({ success: true, data: user.toSafeJSON(req.companyId) });
  } catch (error) {
    return next(error);
  }
};

// GET /api/auth/companies
const listCompanies = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return sendError(res, 401, "Login required");
    const set = new Set(user.accessibleCompanies());
    if (user.isSuperAdmin) {
      const [userCids, candCids] = await Promise.all([
        User.distinct("companyId"),
        Candidate.distinct("companyId"),
      ]);
      for (const cid of [...userCids, ...candCids]) {
        const norm = normalizeCompanyId(cid);
        if (norm) set.add(norm);
      }
    }
    return res.status(200).json({
      success: true,
      data: {
        activeCompanyId: req.companyId,
        companies: [...set].sort(),
      },
    });
  } catch (error) {
    return next(error);
  }
};

// POST /api/auth/switch-company  { companyId }
const switchCompany = async (req, res, next) => {
  try {
    const targetCid = normalizeCompanyId(req.body?.companyId);
    if (!targetCid) return sendError(res, 400, "A valid companyId is required");

    const user = await User.findById(req.user._id);
    if (!user || !user.active) return sendError(res, 401, "Login required");

    if (!user.hasCompanyAccess(targetCid)) {
      return sendError(res, 403, "You do not have access to this company workspace");
    }

    return res.status(200).json({
      success: true,
      data: {
        token: signToken(user, targetCid),
        user: user.toSafeJSON(targetCid),
      },
    });
  } catch (error) {
    return next(error);
  }
};

// POST /api/auth/change-password  { currentPassword, newPassword }
const changePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    const problem = passwordProblem(newPassword);
    if (problem) return sendError(res, 400, problem);

    const user = await User.findById(req.user._id).select("+passwordHash");
    if (!user || !(await verifyPassword(String(currentPassword || ""), user.passwordHash))) {
      return sendError(res, 400, "Current password is wrong");
    }

    user.passwordHash = await hashPassword(newPassword);
    user.tokenVersion = (user.tokenVersion || 0) + 1; // log out other sessions
    await user.save();

    return res.status(200).json({
      success: true,
      message: "Password changed",
      data: { token: signToken(user, req.companyId), user: user.toSafeJSON(req.companyId) },
    });
  } catch (error) {
    return next(error);
  }
};

// ---------------------------------------------------------------
// User management (ADMIN only)
// ---------------------------------------------------------------

// GET /api/users
const listUsers = async (req, res, next) => {
  try {
    let filter = {};
    if (req.user?.isSuperAdmin) {
      if (req.query.companyId) {
        const cid = normalizeCompanyId(req.query.companyId);
        if (cid) filter = withCompanyFilter(cid);
      }
    } else {
      filter = withCompanyFilter(req.companyId);
    }
    const users = await User.find(filter).sort({ createdAt: 1 });
    return res.status(200).json({ success: true, data: users.map((u) => u.toSafeJSON()) });
  } catch (error) {
    return next(error);
  }
};

// POST /api/users  { name, email, password, role, companyId?, companyIds? }
const createUser = async (req, res, next) => {
  try {
    const name = clean(req.body?.name);
    const email = clean(req.body?.email).toLowerCase();
    const role = clean(req.body?.role).toUpperCase() || "REVIEWER";
    const { password } = req.body || {};

    const requestedCid = req.body?.companyId
      ? normalizeCompanyId(req.body.companyId)
      : req.companyId || DEFAULT_COMPANY_ID;

    if (!req.user?.isSuperAdmin && requestedCid !== req.companyId) {
      return sendError(res, 403, "You can only create users in your own company");
    }

    if (!name) return sendError(res, 400, "Name is required");
    if (!EMAIL_RE.test(email)) return sendError(res, 400, "A valid email is required");
    if (!ROLES.includes(role)) return sendError(res, 400, `Role must be one of ${ROLES.join(", ")}`);
    const problem = passwordProblem(password);
    if (problem) return sendError(res, 400, problem);

    if (await User.exists({ email, companyId: requestedCid })) {
      return sendError(res, 409, "A user with this email already exists");
    }

    const companyIds = req.user?.isSuperAdmin && Array.isArray(req.body?.companyIds)
      ? req.body.companyIds.map((c) => normalizeCompanyId(c)).filter(Boolean)
      : [];

    const user = await User.create({
      name,
      email,
      companyId: requestedCid,
      companyIds,
      role,
      passwordHash: await hashPassword(password),
    });
    return res.status(201).json({ success: true, data: user.toSafeJSON() });
  } catch (error) {
    if (error?.code === 11000) return sendError(res, 409, "A user with this email already exists");
    return next(error);
  }
};

// PATCH /api/users/:id  { name?, role?, active?, password?, companyId?, companyIds? }
const updateUser = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidId(id)) return sendError(res, 400, "Invalid user ID");

    const user = await User.findById(id);
    if (!user) return sendError(res, 404, "User not found");
    if (!req.user?.isSuperAdmin && !belongsToCompany(user, req.companyId)) {
      return sendError(res, 404, "User not found");
    }

    const body = req.body || {};
    const isSelf = String(user._id) === String(req.user._id);
    let revokeSessions = false;

    if (body.name !== undefined) {
      const name = clean(body.name);
      if (!name) return sendError(res, 400, "Name cannot be empty");
      user.name = name;
    }

    if (body.role !== undefined) {
      const role = clean(body.role).toUpperCase();
      if (!ROLES.includes(role)) return sendError(res, 400, `Role must be one of ${ROLES.join(", ")}`);
      if (isSelf && role !== "ADMIN") return sendError(res, 400, "You cannot remove your own admin role");
      user.role = role;
    }

    if (body.companyId !== undefined && req.user?.isSuperAdmin) {
      const cid = normalizeCompanyId(body.companyId);
      if (!cid) return sendError(res, 400, "Invalid companyId");
      user.companyId = cid;
    }

    if (body.companyIds !== undefined && req.user?.isSuperAdmin) {
      if (!Array.isArray(body.companyIds)) return sendError(res, 400, "companyIds must be an array");
      user.companyIds = body.companyIds.map((c) => normalizeCompanyId(c)).filter(Boolean);
    }

    if (body.active !== undefined) {
      if (typeof body.active !== "boolean") return sendError(res, 400, "active must be true or false");
      if (isSelf && !body.active) return sendError(res, 400, "You cannot deactivate yourself");
      if (!body.active) revokeSessions = true;
      user.active = body.active;
    }

    if (body.password !== undefined) {
      const problem = passwordProblem(body.password);
      if (problem) return sendError(res, 400, problem);
      user.passwordHash = await hashPassword(body.password);
      revokeSessions = true;
    }

    // never leave a company without an active admin
    if (user.isModified("role") || user.isModified("active")) {
      const wasAdmin = await User.exists({ _id: user._id, role: "ADMIN", active: true });
      const staysAdmin = user.role === "ADMIN" && user.active;
      if (wasAdmin && !staysAdmin) {
        const others = await User.countDocuments(
          withCompanyFilter(user.companyId, { _id: { $ne: user._id }, role: "ADMIN", active: true })
        );
        if (others === 0) return sendError(res, 400, "At least one active admin is required");
      }
    }

    if (revokeSessions) user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();

    return res.status(200).json({ success: true, data: user.toSafeJSON() });
  } catch (error) {
    if (error?.code === 11000) return sendError(res, 409, "A user with this email already exists in that company");
    return next(error);
  }
};

// Called once at startup: creates the first admin from ADMIN_EMAIL /
// ADMIN_PASSWORD when the users collection is empty. Never touches an
// existing user.
const ensureFirstAdmin = async () => {
  if ((await User.estimatedDocumentCount()) > 0) return null;

  const email = clean(process.env.ADMIN_EMAIL).toLowerCase();
  const password = process.env.ADMIN_PASSWORD;

  if (!EMAIL_RE.test(email) || passwordProblem(password)) {
    console.warn(
      "No users exist yet. Set ADMIN_EMAIL and ADMIN_PASSWORD (min 8 characters) in .env " +
        "and restart to create the first admin."
    );
    return null;
  }

  const companyId = normalizeCompanyId(process.env.ADMIN_COMPANY_ID, { fallbackDefault: true });
  const user = await User.create({
    name: clean(process.env.ADMIN_NAME) || "Admin",
    email,
    companyId,
    isSuperAdmin: String(process.env.ADMIN_SUPER || "true").toLowerCase() !== "false",
    role: "ADMIN",
    passwordHash: await hashPassword(password),
  });
  console.log(`First admin created: ${email} (${companyId}) (you can remove ADMIN_PASSWORD from .env now)`);
  return user;
};

module.exports = {
  login,
  signup,
  me,
  listCompanies,
  switchCompany,
  changePassword,
  listUsers,
  createUser,
  updateUser,
  ensureFirstAdmin,
};
