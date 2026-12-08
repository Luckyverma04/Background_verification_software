"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const dns = require("node:dns").promises;
const H = require("./helpers");
const { isPublic, safeRequest } = require("../services/safeRemote.service");
let ctx;
test.before(async () => { ctx = await H.startAll(); });
test.after(async () => { await ctx.stop(); });

test("search filters before pagination and treats regex input literally", async () => {
  await ctx.models.Candidate.insertMany(Array.from({ length: 205 }, (_, index) => ({
    fullName: "Paging Person " + index, email: "paging" + index + "@example.com",
  })));
  const response = await ctx.call("GET", "/candidates?q=Paging%20Person%20204&limit=1");
  assert.equal(response.body.pagination.total, 1);
  assert.equal(response.body.data[0].fullName, "Paging Person 204");
  const literal = await ctx.call("GET", "/candidates?q=%5B");
  assert.equal(literal.status, 200);
});

test("document verification persists in MongoDB and generic edits cannot forge results", async () => {
  const candidate = await ctx.models.Candidate.create({
    fullName: "Document Test", documentVersion: "version-one",
    documentImages: { idImage: Buffer.from("id fixture"), selfie: Buffer.from("selfie fixture") },
  });
  const tesseract = require("tesseract.js");
  const originalWorker = tesseract.createWorker;
  const originalPost = axios.post;
  tesseract.createWorker = async () => ({ recognize: async () => ({ data: { text: "Document Test", confidence: 95 } }), terminate: async () => {} });
  axios.post = async () => ({ status: 200, data: { match: true, distance: .1, threshold_used: .3, face_detected_id: true, face_detected_selfie: true, errors: [] } });
  try {
    await ctx.call("GET", "/auth/me");
    const user = await ctx.models.User.findOne({ role: "ADMIN" });
    const token = require("../middleware/auth.middleware").signToken(user);
    const form = new FormData();
    form.append("id_document", new Blob(["uploaded ID"], { type: "image/jpeg" }), "id.jpg");
    form.append("selfie", new Blob(["uploaded selfie"], { type: "image/jpeg" }), "selfie.jpg");
    const uploaded = await fetch(ctx.base + "/documents/" + candidate._id, { method: "POST", body: form, headers: { Authorization: "Bearer " + token } });
    assert.equal(uploaded.status, 200);
    const result = await ctx.call("POST", "/documents/batch", { candidateIds: [String(candidate._id)] });
    assert.equal(result.status, 200);
    const saved = await ctx.models.Candidate.findById(candidate._id).lean();
    assert.equal(saved.faceVerification.status, "MATCH");
    assert.equal(saved.documentVerification.text, "Document Test");
    assert.equal(saved.documentImages, undefined);
    await ctx.call("PATCH", "/candidates/" + candidate._id, { faceVerification: { status: "FORGED" }, documentImages: {} });
    assert.equal((await ctx.models.Candidate.findById(candidate._id)).faceVerification.status, "MATCH");
    await ctx.call("PATCH", "/candidates/" + candidate._id, { $set: { faceVerification: { status: "FORGED" } } });
    assert.equal((await ctx.models.Candidate.findById(candidate._id)).faceVerification.status, "MATCH");
    const pdf = await fetch(ctx.base + "/documents/" + candidate._id + "/export?format=pdf", { headers: { Authorization: "Bearer " + token } });
    assert.equal(pdf.status, 200);
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), "%PDF");
    const run = await ctx.call("POST", "/bgv-runs", { candidateId: String(candidate._id) });
    assert.equal(run.status, 201);
    assert.equal(run.body.data.documentVerification.face.status, "MATCH");
    const exported = await ctx.call("GET", "/documents/" + candidate._id + "/export");
    assert.equal(exported.body.candidate.documentImages, undefined);
  } finally { axios.post = originalPost; tesseract.createWorker = originalWorker; }
});

test("remote fetch rejects private IPs and revalidates redirects", async () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "::1", "::ffff:127.0.0.1", "169.254.169.254", "fc00::1"]) assert.equal(isPublic(address), false);
  assert.equal(isPublic("8.8.8.8"), true);
  const originalLookup = dns.lookup;
  const originalRequest = axios.request;
  const hosts = [];
  dns.lookup = async hostname => { hosts.push(hostname); return [{ address: hostname === "public.example" ? "8.8.8.8" : "127.0.0.1", family: 4 }]; };
  axios.request = async () => ({ status: 302, headers: { location: "http://internal.example/private" } });
  try {
    await assert.rejects(safeRequest("https://public.example"), /not public/);
    assert.deepEqual(hosts, ["public.example", "internal.example"]);
  } finally { dns.lookup = originalLookup; axios.request = originalRequest; }
});

test("OAuth state is single use, tokens encrypted and status hides credentials", async () => {
  process.env.GOOGLE_CLIENT_ID = "test-client";
  process.env.GOOGLE_CLIENT_SECRET = "test-secret";
  process.env.GOOGLE_REDIRECT_URI = "http://localhost/callback";
  process.env.GOOGLE_TOKEN_KEY = "a".repeat(64);
  const start = await ctx.call("POST", "/google/connect");
  assert.equal(start.status, 200);
  const state = new URL(start.body.data.url).searchParams.get("state");
  const originalPost = axios.post;
  axios.post = async () => ({ data: { access_token: "clear-access-token", refresh_token: "clear-refresh-token", expires_in: 3600 } });
  try {
    const google = require("../services/googleOAuth.service");
    await google.callback("auth-code", state);
    await assert.rejects(google.callback("auth-code", state), /state/);
    const stored = await ctx.models.GoogleConnection.findOne().select("+tokens");
    assert.equal(stored.tokens.includes("clear"), false);
    const status = await ctx.call("GET", "/google/status");
    assert.equal(status.body.data.connected, true);
    assert.equal(status.body.data.tokens, undefined);
    assert.equal(status.body.data.stateHash, undefined);
    const stranger = await ctx.call("GET", "/google/status", undefined, { "X-Reviewer": "Other User" });
    assert.equal(stranger.body.data, null);
  } finally { axios.post = originalPost; }
});
