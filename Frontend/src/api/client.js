import axios from "axios";

// Set VITE_API_URL in Frontend/.env to change (e.g. for deployment)
export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || "http://localhost:5000/api",
});

// ---- Login token (JWT). Sent as "Authorization: Bearer <token>" on every request.
const TOKEN_KEY = "bgv.token";
export const getToken = () => {
  try { return localStorage.getItem(TOKEN_KEY) || ""; } catch { return ""; }
};
export const setToken = (token) => {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* storage unavailable */ }
};
api.interceptors.request.use((config) => {
  const token = getToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// An expired / revoked session sends the user back to the login page
let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn || (() => {}); };
api.interceptors.response.use(
  (r) => r,
  (e) => {
    const url = e?.config?.url || "";
    if (e?.response?.status === 401 && !url.includes("/auth/login")) {
      setToken("");
      onUnauthorized();
    }
    return Promise.reject(e);
  },
);

// Pull a readable message out of any axios error
export const errMsg = (e) =>
  e?.response?.data?.error ||
  e?.response?.data?.message ||
  e?.message ||
  "Something went wrong";

// ---- Auth + users
export const login = (email, password) =>
  api.post("/auth/login", { email, password }).then((r) => r.data.data);
export const getMe = () => api.get("/auth/me").then((r) => r.data.data);
export const changePassword = (currentPassword, newPassword) =>
  api.post("/auth/change-password", { currentPassword, newPassword }).then((r) => r.data.data);
export const getUsers = () => api.get("/users").then((r) => r.data.data);
export const createUser = (body) => api.post("/users", body).then((r) => r.data.data);
export const updateUser = (id, body) => api.patch(`/users/${id}`, body).then((r) => r.data.data);

// ---- Reports + dashboard statistics
export const getRunReport = (id) => api.get(`/bgv-runs/${id}/report`).then((r) => r.data.data);
export const getStats = (days = 14) => {
  let tz = "UTC";
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { /* default */ }
  return api.get("/stats", { params: { days, tz } }).then((r) => r.data.data);
};

// ---- Candidates
export const getCandidates = async (params = {}) => {
  const rows = [];
  let page = 1;
  let totalPages = 1;
  do {
    const response = await api.get("/candidates", { params: { ...params, page, limit: 500 } });
    rows.push(...response.data.data);
    totalPages = response.data.pagination.totalPages;
    page++;
  } while (page <= totalPages);
  return rows;
};
export const getCandidate = (id) => api.get(`/candidates/${id}`).then((r) => r.data.data);
export const createCandidate = (body) => api.post("/candidates", body).then((r) => r.data.data);
export const deleteCandidate = (id) => api.delete(`/candidates/${id}`);
// Uploads a photo (multipart field "image") to Cloudinary via the backend
export const uploadCandidateImage = (file) => {
  const form = new FormData();
  form.append("image", file);
  return api.post("/uploads/candidate-image", form, { timeout: 60 * 1000 }).then((r) => r.data.data);
};

// ---- BGV runs
export const getRuns = () => api.get("/bgv-runs").then((r) => r.data.data);
export const getRun = (id) => api.get(`/bgv-runs/${id}`).then((r) => r.data.data);
export const createRun = (candidateId) =>
  api.post("/bgv-runs", { candidateId }).then((r) => r.data.data);
// search + match can take a while (external search APIs)
export const searchRun = (id) =>
  api.post(`/bgv-runs/${id}/search`, {}, { timeout: 5 * 60 * 1000 }).then((r) => r.data.data);
// Re-parse stored results with the current parser and re-score them.
// No new web search, no provider cost; reviewer decisions are kept.
export const recheckRun = async (id) => {
  await api.post(`/bgv-runs/${id}/renormalize`, {}, { timeout: 5 * 60 * 1000 });
  return api.post(`/bgv-runs/${id}/match`, {}, { timeout: 5 * 60 * 1000 }).then((r) => r.data.data);
};
export const matchRun = (id) =>
  api.post(`/bgv-runs/${id}/match`, {}, { timeout: 5 * 60 * 1000 }).then((r) => r.data.data);

// ---- Matches (human review)
export const getRelevantMatches = (runId, limit = 15, { view = "shortlist", page = 1 } = {}) =>
  api.get(`/candidate-matches/run/${runId}/relevant`, { params: { limit, view, page } }).then((r) => r.data);
export const reviewMatch = (id, reviewStatus, reviewerNotes) =>
  api.patch(`/candidate-matches/${id}`, { reviewStatus, reviewerNotes }).then((r) => r.data.data);

// ---- Per-platform discovery (each platform has its own target and counts)
export const getRunPlatforms = (runId) =>
  api.get(`/bgv-runs/${runId}/platforms`).then((r) => r.data.data);
export const getPlatformMatches = (runId, platform, { view = "shortlist", page = 1, limit } = {}) =>
  api.get(`/candidate-matches/run/${runId}/platform/${platform}`, { params: { view, page, ...(limit ? { limit } : {}) } }).then((r) => r.data);

// ---- Permanent verified identities + manual "Add profile"
export const getKnownProfiles = (runId) =>
  api.get(`/bgv-runs/${runId}/known-profiles`).then((r) => r.data.data);
// Resolves { ok, status, data, duplicate?, existing?, message }. A duplicate (409)
// is an expected answer, not an exception, so the UI can offer to open it.
export const addProfile = async (runId, body) => {
  try {
    const r = await api.post(`/bgv-runs/${runId}/profiles`, body);
    return { ok: true, status: r.status, ...r.data };
  } catch (e) {
    const d = e?.response?.data;
    if (e?.response?.status === 409 && d?.duplicate) return { ok: false, status: 409, ...d };
    throw e;
  }
};
export const revokeVerifiedIdentity = (id, reason) =>
  api.post(`/verified-identities/${id}/revoke`, { reason }).then((r) => r.data.data);

export const updateCandidate = (id, body) => api.patch(`/candidates/${id}`, body).then((r) => r.data.data);

// ---- Google Sheet import (review -> confirm -> sequential search)
export const getSheetStatus = () => api.get("/sheet-import/status").then((r) => r.data.data);
export const syncSheet = () => api.post("/sheet-import/sync", {}, { timeout: 2 * 60 * 1000 }).then((r) => r.data.data);
export const getSheetItems = async () => {
  const rows = [];
  let page = 1;
  let batch;
  do {
    const response = await api.get("/sheet-import/items", { params: { page, limit: 500, allSources: true } });
    batch = response.data.data;
    rows.push(...batch);
    page++;
  } while (batch.length === 500);
  return rows;
};
export const confirmSheetCandidates = (candidateIds, acknowledgeIncomplete = false) =>
  api.post("/sheet-import/confirm", { candidateIds, acknowledgeIncomplete }).then((r) => r.data.data);
export const unconfirmSheetCandidates = (candidateIds) =>
  api.post("/sheet-import/unconfirm", { candidateIds }).then((r) => r.data.data);
export const startSheetQueue = (candidateIds) => api.post("/sheet-import/queue/start", { candidateIds }).then((r) => r.data.data);
export const retrySheetFailed = (candidateIds) => api.post("/sheet-import/queue/retry", { candidateIds }).then((r) => r.data.data);
export const cancelSheetQueue = (candidateIds) => api.post("/sheet-import/queue/cancel", { candidateIds }).then((r) => r.data.data);
