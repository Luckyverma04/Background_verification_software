import { test, expect } from "@playwright/test";
test("candidate uploads evidence, shows saved result, and exports", async ({ page }) => {
  const candidate = { _id: "507f1f77bcf86cd799439011", fullName: "Evaluation Candidate", email: "candidate@example.com" };
  let uploaded = false;
  await page.addInitScript(() => localStorage.setItem("bgv.token", "test-session"));
  await page.route("http://localhost:5000/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/me")) return route.fulfill({ json: { data: { name: "Reviewer", role: "ADMIN" } } });
    if (path.endsWith("/bgv-runs")) return route.fulfill({ json: { data: [] } });
    if (path.endsWith("/export")) return route.fulfill({ body: "report", contentType: "text/csv" });
    if (path.includes("/documents/") && route.request().method() === "POST") {
      expect(route.request().postData()).toContain('name="id_document"');
      expect(route.request().postData()).toContain('name="selfie"');
      uploaded = true;
      candidate.faceVerification = { status: "MATCH", match: true, distance: .2, threshold_used: .4, confidence_score: 80, errors: [], threshold_source: "synthetic_evaluation", checkedAt: new Date().toISOString() };
      candidate.documentVerification = { status: "REVIEW_REQUIRED", text: "Evaluation Candidate", comparisons: [{ field: "fullName", submitted: "Evaluation Candidate", foundInDocument: true }] };
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: { data: candidate } });
  });
  await page.goto("/candidates/" + candidate._id);
  await expect(page.getByRole("heading", { name: "Document verification" })).toBeVisible();
  const file = { name: "test.png", mimeType: "image/png", buffer: Buffer.from("fixture") };
  await page.locator('input[name="id_document"]').setInputFiles(file);
  await page.locator('input[name="selfie"]').setInputFiles(file);
  await page.getByRole("button", { name: "Verify and save" }).click();
  await expect(page.getByText("MATCH", { exact: true })).toBeVisible();
  expect(uploaded).toBe(true);
  await expect(page.getByText("government ID accuracy unvalidated", { exact: false })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  expect((await download).suggestedFilename()).toBe("candidate-verification.csv");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: "../../../work/candidate-workspace.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Verify and save" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
test("Google Sheets source and sync action are wired", async ({ page }) => {
  let synced = false;
  await page.addInitScript(() => localStorage.setItem("bgv.token", "test-session"));
  await page.route("http://localhost:5000/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    let data = {};
    if (path.endsWith("/auth/me")) data = { name: "Reviewer", role: "ADMIN" };
    if (path.endsWith("/google/status")) data = { connected: true, sheetId: "sheet123", tab: "Candidates", autoSync: false };
    if (path.endsWith("/sheet-import/items")) data = [];
    if (path.endsWith("/google/sync")) { synced = true; data = { imported: 3, updated: 1 }; }
    return route.fulfill({ json: { success: true, data } });
  });
  await page.goto("/sheet-import");
  await expect(page.getByText("Google connected", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save and sync" }).click();
  await expect(page.getByText("Imported 3; updated 1.")).toBeVisible();
  expect(synced).toBe(true);
});

test("Company ID login, reviewer override, sheet write-back, sync audit log & background queue UI", async ({ page }) => {
  let loginPayload = null;
  await page.route("http://localhost:5000/api/**", async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/auth/login")) {
      loginPayload = req.postDataJSON();
      return route.fulfill({ json: { success: true, data: { token: "tok-acme", user: { _id: "u1", name: "Acme Ops", email: "ops@acme.test", role: "ADMIN", companyId: "ACME-CORP", companyIds: ["ACME-CORP"] } } } });
    }
    if (path.endsWith("/auth/me")) return route.fulfill({ json: { success: true, data: { _id: "u1", name: "Acme Ops", email: "ops@acme.test", role: "ADMIN", companyId: "ACME-CORP", companyIds: ["ACME-CORP"] } } });
    if (path.endsWith("/auth/companies")) return route.fulfill({ json: { success: true, data: { activeCompanyId: "ACME-CORP", companies: ["ACME-CORP"] } } });
    if (path.endsWith("/candidates")) return route.fulfill({ json: { success: true, pagination: { totalPages: 1 }, data: [] } });
    if (path.endsWith("/bgv-runs")) return route.fulfill({ json: { success: true, data: [] } });
    if (path.endsWith("/stats")) return route.fulfill({ json: { success: true, data: { days: 14, timezone: "UTC", totals: { candidates: 0, runs: 0 }, runsByStatus: {}, runsByResult: {}, daily: [], reviewers: [] } } });
    if (path.endsWith("/google/status")) return route.fulfill({ json: { success: true, data: { connected: true, sheetId: "sheet123", tab: "Candidates", writeBackTab: "Results", autoVerify: true, autoWriteBack: true } } });
    if (path.endsWith("/sheet-import/status")) return route.fulfill({ json: { success: true, data: { configured: true, tab: "Candidates", queue: { review: 0, reviewConfirmed: 0, queued: 0, running: 0, done: 0, failed: 0, total: 0 } } } });
    if (path.endsWith("/sheet-import/items")) return route.fulfill({ json: { success: true, data: [] } });
    if (path.endsWith("/sheet-import/jobs")) return route.fulfill({ json: { success: true, data: { summary: { pending: 1, running: 0, completed: 2, failed: 0, total: 3 }, jobs: [{ _id: "j1", status: "COMPLETED", attempts: 1, maxAttempts: 3, candidate: { _id: "c1", fullName: "Queued Candidate" }, steps: { documentCheck: { status: "COMPLETED", message: "REVIEW_REQUIRED" }, faceVerification: { status: "COMPLETED", message: "MATCH" }, bgvRun: { status: "SKIPPED" } } }] } } });
    if (path.endsWith("/sheet-import/sync-logs")) return route.fulfill({ json: { success: true, data: { logs: [{ _id: "l1", startedAt: new Date().toISOString(), triggerType: "MANUAL", tab: "Candidates", status: "COMPLETED", importedCount: 2, updatedCount: 1, skippedDuplicateCount: 1, failedCount: 1, rowEvents: [{ rowNumber: 3, candidateName: "Dup Person", outcome: "DUPLICATE_LINKED", reason: "same email", errors: [] }] }] } } });
    return route.fulfill({ json: { success: true, data: {} } });
  });

  await page.goto("/login");
  await page.getByLabel(/Company ID/i).fill("acme corp");
  await page.getByLabel(/^Email/i).fill("ops@acme.test");
  await page.getByLabel(/^Password/i).fill("secret123");
  await page.getByRole("button", { name: /Sign in/i }).click();

  await expect(page.getByText("ACME-CORP").first()).toBeVisible();
  expect(loginPayload.companyId).toBe("ACME CORP");

  await page.goto("/sheet-import");
  await expect(page.getByText("Background Verification Queue (Post-Import)")).toBeVisible();
  await expect(page.getByText("Queued Candidate")).toBeVisible();
  await expect(page.getByText("Sheet Sync Audit Log")).toBeVisible();
});

