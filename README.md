# BGV Automation — Multi-Tenant Background Verification, Biometric Face Match & Google Sheets Pipeline

Human-in-the-loop background verification platform built with **Node.js + Express 5 + MongoDB**, **React 19 + Vite**, **Python FastAPI** (YuNet + SFace biometric face comparison on port `8002` and BGE-M3 semantic re-ranking on port `8001`), and **Google OAuth 2.0 Sheets Sync**.

Give the platform a candidate (manually, via photo/ID upload, or automatically polled from a Google Sheet), and it:

1. **Ingests & deduplicates** candidates per company (`companyId`) with complete sync audit logs (`SheetSyncLog`),
2. **Queues jobs sequentially** (`concurrency = 1`, `#1 → #2 → #3`) through OCR (`tesseract.js`) and **YuNet + SFace biometric face comparison** (`ID document` vs `selfie`),
3. **Discovers & scores** public profiles across **30+ platforms** (LinkedIn, GitHub, X, Instagram, Facebook, Stack Overflow, Kaggle, …) using multi-signal identity evidence + BGE-M3 semantic re-ranking,
4. **Keeps human reviewers in control** with ranked shortlists, manual overrides (`APPROVE` / `REJECT` / `NEEDS_REVIEW`), immutable audit footsteps (`VerificationLog`), **Google Sheet status write-back**, and live **Admin Dashboard Analytics** (6-stage footsteps funnel, Pie Chart vs. Donut Chart, and audit feed).

> **Nothing is ever auto-approved.** Scores, OCR outputs, and face distances prioritize what a human reviewer inspects first.

![System Architecture](docs/images/architecture-pipeline.svg)

---

## Contents

- [Visual Walkthrough & Screenshots](#visual-walkthrough--screenshots)
- [End-to-End Footsteps & Data Analysis Flow](#end-to-end-footsteps--data-analysis-flow)
- [Biometric Face Verification & Document OCR](#biometric-face-verification--document-ocr)
- [Pie Chart vs. Donut Chart & Admin Data Analysis](#pie-chart-vs-donut-chart--admin-data-analysis)
- [Core Features](#core-features)
- [How Identity Matching & Scoring Work](#how-identity-matching--scoring-work)
- [Tech Stack & Project Structure](#tech-stack--project-structure)
- [Quick Start](#quick-start)
- [Google OAuth 2.0 & Auto-Sync Setup](#google-oauth-20--auto-sync-setup)
- [Configuration Reference](#configuration-reference)
- [Login, Multi-Company Isolation & Roles](#login-multi-company-isolation--roles)
- [Using the App](#using-the-app)
- [API Overview](#api-overview)
- [Tests, Calibration & Benchmarks](#tests-calibration--benchmarks)
- [Performance & Cost Controls](#performance-and-cost-controls)
- [Deploy on Render](#deploy-on-render)
- [Troubleshooting](#troubleshooting)
- [Image Links](#image-links)

---

## Visual Walkthrough & Screenshots

_All screenshots use sample/demo data._

| Light Theme Dashboard | Dark Theme Dashboard |
|---|---|
| ![Dashboard Light](docs/screenshots/dashboard.png) | ![Dashboard Dark](docs/screenshots/dashboard-dark.png) |

| Run Review & Identity Matching | Run Review (Dark Mode) |
|---|---|
| ![Run Review](docs/screenshots/review.png) | ![Run Review Dark](docs/screenshots/review-dark.png) |

| Candidate Profile & Face Verification | Add Candidate |
|---|---|
| ![Candidate Profile](docs/screenshots/candidate.png) | ![Add Candidate](docs/screenshots/add.png) |

| Login | Users (Admin) |
|---|---|
| ![Login](docs/screenshots/login.png) | ![Users](docs/screenshots/users.png) |

| Printable Audit Report (PDF) | Mobile Layout |
|---|---|
| ![Verification Report](docs/screenshots/report.png) | <img src="docs/screenshots/mobile.png" alt="Mobile layout" width="260"> |

---

## End-to-End Footsteps & Data Analysis Flow

![Pipeline Footsteps & Data Analysis](docs/images/footsteps-data-flow.svg)

Every record leaves structured **verification footsteps** across all 6 stages, recorded in MongoDB (`VerificationLog`, `VerificationJob`, `SheetSyncLog`) and queried live by the Admin Dashboard:

1. **Candidate Intake & Auto-Fetch Watcher**: Polls configured Google Sheets at `pollIntervalMin` / `SHEET_SYNC_INTERVAL_MIN` via `googleOAuth.pollAutoSyncTick()` (or manual **Sync now**). Checks email, phone, and ID number per `companyId` to link duplicates cleanly without crashes.
2. **Number-by-Number Sequential Queue (`concurrency = 1`)**: New or modified rows receive monotonic `sequenceNumber` values and execute strictly one-by-one (`#1 → #2 → #3`, honoring `SHEET_QUEUE_DELAY_MS`) with exponential backoff retries (`maxAttempts = 3`).
3. **Document OCR & Biometric Face Verification**: Runs `tesseract.js` OCR on government IDs and forwards `ID document` + `selfie` portraits to the private FastAPI SFace service (`:8002/compare`).
4. **30+ Platform Web Discovery & Multi-Signal Scoring**: Queries Tavily and Serper, enriches public profile pages, runs field-by-field identity checks (`candidateMatch.service.js`), and optionally re-ranks via BGE-M3 (`:8001`).
5. **Human-in-the-Loop Review & Reviewer Overrides**: Reviewers approve/reject candidate profiles or apply final overrides (`APPROVE`, `REJECT`, `NEEDS_REVIEW`) with reviewer identity, timestamp, and mandatory remarks for glare/low-confidence edge cases.
6. **Google Sheet Write-Back & Audit Exports**: Writes verification outcome (`VERIFIED`, `MISMATCH`, `NEEDS_REVIEW`), confidence score, remarks, and timestamp back to the target Google Sheet tab and embeds sign-off details into **CSV**, **JSON**, and **printable PDF** reports.

---

## Biometric Face Verification & Document OCR

The platform verifies identity documents and live selfies using two dedicated components wired into both manual candidate review and the post-import sequential queue:

| Component | Location | Port / Runtime | Responsibility |
|---|---|---|---|
| **Face Verification Service** | `Backend/ml-service/face_service.py` | `:8002` (FastAPI + OpenCV ONNX) | Detects faces (`YuNet`), crops & aligns embeddings (`SFace`), verifies **exactly 1 face** per image, computes normalized cosine distance & confidence score (`0–100`) |
| **Calibration Script** | `Backend/ml-service/calibrate_face.py` | Python CLI | Evaluates labeled same/different portrait pairs (`generate_eval_dataset.py`) and writes a validated cosine distance threshold to `face-threshold.env` |
| **Document & OCR Bridge** | `Backend/services/documentVerification.service.js` | Node.js + `tesseract.js` | SSRF-guarded image download (rejects private IPs & validates redirects), OCR text extraction, `/compare` forwarding, bounding-box persistence (`face_boxes`), and `DOCUMENT_VERIFIED` / `FACE_VERIFIED` logging |

### Face Verification States & Outcomes

| Status | Trigger Condition | UI & Write-Back Behavior |
|---|---|---|
| `MATCH` | Single face detected in ID + selfie and cosine `distance <= FACE_DISTANCE_THRESHOLD` | Shows green badge + bounding-box overlay (`face-box`) on portraits |
| `MISMATCH` | Faces detected in both images, cosine `distance > FACE_DISTANCE_THRESHOLD` | Flags candidate for reviewer override / rejection |
| `UNUSABLE` | Missing face (`No face detected in selfie`), multiple faces, unreadable image, or >5 MB / invalid format (`422`) | Records error reason on `Candidate` & `SheetSyncLog` row event |
| `UNAVAILABLE` | FastAPI face service (`:8002`) unreachable or uncalibrated (`503`) | Triggers retry/backoff in queue (`isRetryableError`), preserves safety without auto-approving |

> **Security**: `face_service.py` validates `JPEG`/`PNG`/`WEBP` images (max 5 MB / 16 MP), strips EXIF orientation safely via `ImageOps.exif_transpose`, and runs behind the authenticated Express backend on loopback (`127.0.0.1:8002`).

---

## Pie Chart vs. Donut Chart & Admin Data Analysis

![Pie Chart vs. Donut Chart & Admin Analytics](docs/images/pie-vs-donut-analytics.svg)

The Dashboard (`Frontend/src/pages/Dashboard.jsx`) turns live database aggregations into interactive visualizations powered by `GET /api/stats` and `GET /api/verification-logs/recent`:

- **Collapsible Quick Panels (Zero Scroll Clutter)**: **Needs your review**, **Recent runs**, and **Admin Verification Footsteps** are collapsed by default in a burger control menu (**Quick panels**), persisted in `localStorage` (`bgv.dashboardPanels`), and can be expanded/collapsed independently at any time.
- **6-Stage Pipeline Footsteps Funnel**: Displays exact counts and conversion percentages from **Step 1: Candidate Intake** through **Step 6: Sheet Write-Back**, alongside rate KPIs (**Face match rate %**, **Clear run rate %**, **Sheet duplicates caught**, **Sheet write-backs pushed**).
- **Pie Chart vs. Donut Chart (`CircleChart` in `Frontend/src/components/Charts.jsx`)**:
  - **Pie Chart · BGV Run Outcomes**: Solid wedges with percentage slice labels (`Clear`, `Issue found`, `Inconclusive`, `Pending / Review`).
  - **Donut Chart · Identity & Doc Checks**: Ring visualization with centered total/hover focus (`Face matched`, `Face mismatch`, `Doc review`, `Pending / Other`).
- **Activity & Reviewer Throughput**: 14 / 30 / 90-day daily bars, review decision splits, status bars, and per-reviewer activity (`BarChart` & `HBarList`).

---

## Core Features

- **Company ID Login & Multi-Tenant Isolation**: Normalized `companyId` binding across user signup/login (`acme corp` → `ACME-CORP`), company switching (`POST /api/auth/switch-company`), and strict `withCompanyFilter(companyId)` query scoping across all models, jobs, logs, stats, and exports.
- **Google OAuth 2.0 & Auto-Sync Watcher**: Single-use `GoogleOAuthState` tokens (supporting concurrent tabs and `:5173`/`:5174` origins), configurable polling intervals (`1m`–`30m`), instant `PATCH /api/google/auto-sync` toggle, and tab discovery.
- **Duplicate Detection & Sheet Sync Audit Log**: Detects matching email, phone, or ID numbers within `companyId`, safely links/fills blank fields without `409` crashes, and records row-level `SheetSyncLog` events (`IMPORTED`, `UPDATED`, `DUPLICATE_LINKED`, `FAILED`).
- **Google Sheet Write-Back**: Automatic write-back on completion (`autoWriteBack`) plus a manual **Push Status to Sheet** button per candidate writing outcome, confidence, reviewer remarks, and timestamp.
- **Verified Identity Registry**: Approved profiles are remembered per candidate and reused on subsequent runs unless profile details change (which triggers re-review).
- **Two-Color Mixture Themes & Hover Icon Rail**: Collapsible `72px` sidebar that expands smoothly to `248px` on hover, paired with a header Light/Dark switcher (`#EEF2FF → #E0F2FE` light gradient, `#0B1120 → #15193B` dark gradient).

---

## How Identity Matching & Scoring Work

Matching evaluates **identity first** (whether a discovered profile belongs to the same person); relevance only affects shortlist ordering.

### Identity Score Breakdown (0–100)

| Evidence Signal | Max Points | Handling Rules |
|---|---|---|
| **Full Name** | 40 | Required; handles word order, middle names, initials, and 1-letter typos |
| **Current Employer** | 25 | Normalizes equivalents (`TCS` = `Tata Consultancy Services`, `Pvt. Ltd.` suffixes) |
| **Education (Institution)** | 13 | Normalizes aliases (`IIT` = `Indian Institute of Technology`, campus names) |
| **Location (City / State / Country)** | 12 | City gives full points; state/country matches score proportionally (`Bangalore` = `Bengaluru`) |
| **Job Title** | 10 | Normalizes role titles (`developer` = `engineer`, `SDE` = `Software Engineer`) |

- Missing fields on either side are treated as **unknown**, never penalized.
- Contradicting employer, country, or city subtracts points and can trigger `CONFLICT`.
- Only candidate-supplied profile URLs count as direct URL matches; search-discovered URLs require independent evidence.

### Match Statuses

| Status | Meaning |
|---|---|
| `STRONG` | Name matches + at least two independent corroborating signals with zero contradictions (`score >= 80`, or name + employer + city >= 90% of available max) |
| `POSSIBLE` | Name matches + at least one independent signal |
| `REVIEW_REQUIRED` | Plausible candidate needing human confirmation |
| `WEAK` | Name-only match or non-personal page (article, directory, search listing) |
| `CONFLICT` | Same name with contradicting employment, location, or identity evidence |

### Search Result Parsing (`resultMerge.service.js`)

Normalizes raw Tavily/Serper snippets across common layouts:
- LinkedIn: `Name - Title - Company | LinkedIn`, `Name - City, State, Country | Professional Profile`, `Experience:` / `Education:` / `Location:` blocks
- GitHub: `user (Full Name) · GitHub`
- X / Instagram / Facebook: `@handle` headers and `Works at … · Lives in …` bios

---

## Tech Stack & Project Structure

| Layer | Technology |
|---|---|
| **Backend API** | Node.js 20+, Express 5, Mongoose 9 (MongoDB), JWT, Axios, `tesseract.js` |
| **Biometric Face & ML** | Python 3.10+, FastAPI, OpenCV ONNX (`YuNet`, `SFace`), `sentence-transformers` (`BAAI/bge-m3`) |
| **Search Providers** | Tavily API, Serper (Google Search) API |
| **Google Integration** | Google OAuth 2.0 + Google Sheets API v4 (and optional Service Account) |
| **Media Storage** | Cloudinary (candidate photo uploads) |
| **Frontend UI** | React 19, Vite 8, React Router 7, custom responsive CSS with SVG Data Charts |
| **Testing** | `node:test`, `mongodb-memory-server`, `pytest` (`ml-service/tests`), `oxlint` |

```text
D:\Bgv\Bgv-v11-full\
├── Backend/
│   ├── server.js                          # API entrypoint (:5000) + OAuth/Sheet sync polling
│   ├── app.js                             # Express middleware, CORS, JWT auth, route mounting
│   ├── controllers/                       # auth, bgvRun, candidate, candidateMatch, evidence,
│   │                                      # identityGroup, profile, report, searchResult, sheetImport, verificationLog
│   ├── models/                            # User, Candidate, BgvRun, CandidateMatch, SearchResult,
│   │                                      # VerifiedIdentity, GoogleConnection, GoogleOAuthState,
│   │                                      # SheetImportRow, SheetSyncLog, VerificationJob, VerificationLog
│   ├── services/                          # googleOAuth, googleToken, sheetImport, sheetWriteBack,
│   │                                      # verificationQueue (concurrency=1), documentVerification,
│   │                                      # reviewerOverride, candidateExport, candidateSearch, candidateMatch,
│   │                                      # profileEnrichment, verifiedIdentity, verificationLog
│   ├── ml-service/
│   │   ├── face_service.py                # FastAPI YuNet + SFace face comparison service (:8002)
│   │   ├── calibrate_face.py              # Threshold calibration -> face-threshold.env
│   │   ├── app.py                         # FastAPI BGE-M3 semantic similarity service (:8001)
│   │   └── requirements-face.txt / requirements.txt
│   ├── tests/                             # node:test suites (auth, match accuracy, sheet import, production-wave)
│   └── benchmark/                         # Offline precision/recall & pipeline latency benchmarks
├── Frontend/
│   └── src/
│       ├── pages/                         # Dashboard (Footsteps, Pie vs Donut), Candidates, CandidateDetail,
│       │                                  # AddCandidate, SheetImport, Runs, RunReview, RunReport, Users, Account, Login
│       ├── components/                    # Charts (BarChart, HBarList, CircleChart), FaceVerification,
│       │                                  # GoogleSheetsConnection, KnownProfiles, ui, Icon
│       ├── layout/                        # Hover-expandable icon rail Sidebar & Topbar (theme toggle)
│       ├── api/client.js                  # Axios client with Bearer JWT & error extraction
│       └── utils/theme.js                 # Light/Dark persistence (localStorage)
└── docs/
    ├── images/                            # architecture-pipeline.svg, footsteps-data-flow.svg, pie-vs-donut-analytics.svg
    └── screenshots/                       # Application UI screenshots
```

---

## Quick Start

### Requirements
- **Node.js 20+** and npm
- **MongoDB** (local `mongodb://127.0.0.1:27017/bgv` or MongoDB Atlas)
- **Python 3.10+** (for FastAPI Face Verification `:8002` and optional BGE-M3 `:8001`)
- **API Keys**: [Tavily](https://tavily.com) and/or [Serper](https://serper.dev); optional [Cloudinary](https://cloudinary.com)

### 1. Backend API (`:5000`)

```powershell
cd Backend
npm install
Copy-Item .env.example .env
```

Generate a `JWT_SECRET` (minimum 32 characters) and `GOOGLE_TOKEN_KEY` (64 hex chars):

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Configure `Backend/.env`:

```env
PORT=5000
MONGO_URI=mongodb://127.0.0.1:27017/bgv
JWT_SECRET=<generated-secret>
CORS_ORIGIN=http://localhost:5173,http://localhost:5174
TAVILY_API_KEY=...
SERPER_API_KEY=...
ADMIN_EMAIL=admin@company.com
ADMIN_PASSWORD=<min-8-chars>
FACE_SERVICE_URL=http://127.0.0.1:8002
ML_SERVICE_URL=http://127.0.0.1:8001
```

Start the API:

```powershell
npm start        # or npm run dev
```

### 2. Face Verification Service (`:8002`)

```powershell
cd Backend/ml-service
pip install -r requirements-face.txt
uvicorn face_service:app --host 127.0.0.1 --port 8002
```

> Make sure `face-threshold.env` (generated by `calibrate_face.py`) or `FACE_DISTANCE_THRESHOLD` is set before sending `/compare` requests.

### 3. BGE-M3 ML Similarity Service (`:8001`, optional)

```powershell
cd Backend/ml-service
pip install -r requirements.txt
uvicorn app:app --host 127.0.0.1 --port 8001
```

First run downloads `BAAI/bge-m3` (~2 GB). If omitted, ranking seamlessly uses rule-based identity scoring.

### 4. Frontend (`:5173`)

```powershell
cd Frontend
npm install
npm run dev
```

Open **http://localhost:5173** and sign in with your Company ID, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`.

---

## Google OAuth 2.0 & Auto-Sync Setup

### Option A — Interactive Google OAuth 2.0 (Import + Write-Back)
1. In **Google Cloud Console → APIs & Services → Credentials**, enable **Google Sheets API** and create an **OAuth 2.0 Client ID** (Web application).
2. Add the exact **Authorised redirect URI**:
   ```text
   http://localhost:5000/api/google/callback
   ```
3. Configure `Backend/.env`:
   ```env
   GOOGLE_CLIENT_ID=...
   GOOGLE_CLIENT_SECRET=...
   GOOGLE_REDIRECT_URI=http://localhost:5000/api/google/callback
   GOOGLE_TOKEN_KEY=<64-hex-chars>
   VERIFICATION_QUEUE_CONCURRENCY=1
   SHEET_QUEUE_DELAY_MS=2000
   ```
4. Open **Google Sheet** in the app, click **Connect Google**, paste your Sheet URL/ID, pick your source & write-back tabs, select a polling interval (`1–30 min`), and toggle Auto-sync / Auto-verify / Auto write-back.

### Option B — Service Account (Read-Only Sheet Polling)
1. Create a Service Account in Google Cloud Console, download JSON outside git (e.g. `Backend/secrets/google-sa.json`), and share the target Sheet as **Viewer**.
2. Set `GOOGLE_SHEET_ID`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `GOOGLE_SHEET_TAB`, and `SHEET_SYNC_INTERVAL_MIN` in `Backend/.env`.

---

## Configuration Reference

All options and defaults are listed in `Backend/.env.example`:

| Variable | Default | Purpose |
|---|---|---|
| `MONGO_URI` | required | MongoDB connection string |
| `JWT_SECRET` | required (32+ chars) | Signs session tokens |
| `TAVILY_API_KEY` / `SERPER_API_KEY` | required (at least one) | Web profile discovery providers |
| `CORS_ORIGIN` | `http://localhost:5173` | Allowed frontend origins (comma-separated) |
| `FACE_SERVICE_URL` | `http://127.0.0.1:8002` | Private YuNet/SFace face service URL |
| `FACE_DISTANCE_THRESHOLD` | calibrated in `face-threshold.env` | Cosine distance cutoff for face matches |
| `ML_SERVICE_URL` | optional (`http://127.0.0.1:8001`) | Optional BGE-M3 semantic scoring service |
| `GOOGLE_CLIENT_ID` / `SECRET` / `REDIRECT_URI` / `TOKEN_KEY` | optional | Google OAuth 2.0 import & write-back |
| `SHEET_SYNC_INTERVAL_MIN` | `5` (`0` = manual for service account) | Polling interval for auto-fetch watcher |
| `VERIFICATION_QUEUE_CONCURRENCY` | `1` | Strict sequential worker count (`1` = `#1 → #2 → #3`) |
| `SHEET_QUEUE_DELAY_MS` | `2000` | Inter-candidate delay in ms |
| `CLOUDINARY_CLOUD_NAME` / `API_KEY` / `API_SECRET` | optional | Candidate portrait uploads |
| `GITHUB_TOKEN` | optional | Higher GitHub enrichment rate limits |

---

## Login, Multi-Company Isolation & Roles

Every API route except `GET /api/health`, `POST /api/auth/login`, `POST /api/auth/signup`, and `GET /api/google/callback` requires `Authorization: Bearer <token>`.

| Role | Capabilities |
|---|---|
| **Reviewer** | Add/edit candidates within their `companyId`, trigger runs, review matches, run document/face checks, record reviewer overrides, push sheet status, sync company Google Sheets |
| **Admin** | Everything a Reviewer can do, plus delete records, manage company users (`/users`), view full Admin Verification Footsteps & Data Analytics, and switch companies if granted `isSuperAdmin` |

- Deactivating a user or changing/resetting a password invalidates active tokens immediately.
- The last active admin in a company cannot be demoted or deactivated.

---

## Using the App

1. **Log in with Company ID**: Enter your email, password, and Company ID (automatically normalized, e.g. `ACME-CORP`).
2. **Import or Add Candidates**: Connect your Google Sheet in **Google Sheet** (with optional auto-sync & auto-verify) or add a candidate manually with ID + selfie images.
3. **Monitor Sequential Queue**: Watch records run `#1 → #2 → #3` across **Doc**, **Face**, **BGV**, and **Sheet** step indicators.
4. **Inspect Face Verification & Matches**: On a candidate or run review page, compare ID vs. selfie bounding boxes & confidence score alongside ranked social profile matches (`STRONG`, `POSSIBLE`, `CONFLICT`).
5. **Apply Reviewer Override & Write-Back**: Submit **Approve / Reject / Needs Review** with notes, push outcome to Google Sheets, or export **CSV / JSON / PDF**.
6. **Review Admin Data Analysis**: Open the **Dashboard**, toggle **Needs review**, **Recent runs**, or **Admin Footsteps** from **Quick panels**, and analyze the **6-Stage Footsteps Funnel**, **Activity**, and **Pie Chart vs. Donut Chart** breakdowns.

---

## API Overview

Base URL `http://localhost:5000/api`:

| Area | Endpoints |
|---|---|
| **Health & Auth** | `GET /health` · `POST /auth/signup` · `POST /auth/login` · `GET /auth/me` · `GET /auth/companies` · `POST /auth/switch-company` · `POST /auth/change-password` |
| **Users (Admin)** | `GET /users` · `POST /users` · `PATCH /users/:id` |
| **Admin Analytics & Stats** | `GET /stats?days=14&tz=Asia/Kolkata` (`totals`, `daily`, `runsByStatus`, `runsByResult`, `reviewers`, `analytics.footstepsFunnel`, `analytics.faceStats`, `analytics.documentStats`, `analytics.sheetSyncStats`, `analytics.rates`) |
| **Verification Footsteps Log** | `GET /verification-logs/recent?limit=25&action=...` · `GET /verification-logs/run/:bgvRunId` · `GET /verification-logs/candidate/:candidateId` · `GET /verification-logs/:id` |
| **Face & Documents** | `POST /documents/verify/:candidateId` · `POST /documents/batch` · `GET /face-comparisons/...` |
| **Candidates & Overrides** | `GET/POST /candidates` · `GET/PATCH/DELETE /candidates/:id` · `POST /candidates/:id/review` · `POST /candidates/:id/push-sheet` · `GET /candidates/:id/export?format=csv\|json\|pdf` |
| **BGV Runs & Matches** | `GET/POST /bgv-runs` · `GET/PATCH /bgv-runs/:id` · `GET /bgv-runs/:id/report` · `POST /bgv-runs/:id/search` · `POST /bgv-runs/:id/match` · `POST /bgv-runs/:id/renormalize` · `GET/POST /bgv-runs/:id/profiles` · `GET/POST /bgv-runs/:id/final-result` · `PATCH /candidate-matches/:id` |
| **Google OAuth & Sync** | `GET /google/diagnostics` · `GET /google/status` · `POST /google/connect` · `GET /google/callback` · `GET /google/tabs` · `POST /google/source` · `PATCH /google/auto-sync` · `POST /google/sync` · `DELETE /google` |
| **Sheet Import Queue** | `GET /sheet-import/status` · `POST /sheet-import/sync` · `GET /sheet-import/items` · `GET /sheet-import/sync-logs` · `GET /sheet-import/jobs` · `POST /sheet-import/jobs/retry` · `POST /sheet-import/push/:candidateId` · `POST /sheet-import/confirm` · `/unconfirm` · `/queue/start` · `/queue/retry` · `/queue/cancel` |

---

## Tests, Calibration & Benchmarks

```powershell
# Backend integration & unit suites (in-memory MongoDB, 140 tests)
cd Backend
npm test

# Matching accuracy suite (no DB required)
node --test tests/match-accuracy.test.js

# Precision@15 & recall benchmark
npm run benchmark:matching

# Frontend lint & production build
cd Frontend
npm run lint
npm run build

# Python Face Service calibration & tests
cd Backend/ml-service
python calibrate_face.py
pytest
```

---

## Performance and Cost Controls

- **Provider Concurrency & Caching**: Shared global provider concurrency limit, 6-hour response cache (`PROVIDER_CACHE_TTL_MS`) with in-flight deduplication, and retries only on `429` / `5xx` / timeouts.
- **Discovery Call Budget**: `PLATFORM_DISCOVERY_MAX_CALLS`, `PLATFORM_MAX_QUERIES`, and `PLATFORM_STALL_QUERIES` prevent runaway search costs.
- **Profile Reuse**: Repeat runs reuse stored profiles and fresh enrichments while preserving human review boundaries.
- **Sequential Queue Safety**: `VERIFICATION_QUEUE_CONCURRENCY=1` prevents parallel OOM/429 bursts on OCR, `:8002` face inference, and Google Sheets rate limits.
- **ML Circuit Breaker**: BGE-M3 runs behind a bounded concurrency & cooldown breaker (`ML_BREAKER_THRESHOLD`), degrading safely without throwing `0` scores.

---

## Deploy on Render

1. **MongoDB Atlas**: Create a cluster, whitelist Render egress, and copy `MONGO_URI`.
2. **Backend Web Service**: Root Directory `Backend`, Build Command `npm ci --omit=dev`, Start Command `npm start`, Health Check `/api/health`. Set `TRUST_PROXY=1`, `JWT_SECRET`, `CORS_ORIGIN`, `GOOGLE_REDIRECT_URI` (`https://<backend-host>/api/google/callback`), `GOOGLE_TOKEN_KEY`, `FACE_SERVICE_URL`, and search keys.
3. **Face / ML Python Service**: Deploy `Backend/ml-service` (`uvicorn face_service:app --host 0.0.0.0 --port $PORT`).
4. **Frontend Static Site**: Root Directory `Frontend`, Build Command `npm ci && npm run build`, Publish Directory `dist`, `VITE_API_URL=https://<backend-host>/api`, with a `/* -> /index.html` rewrite rule.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `redirect_uri_mismatch` during Google OAuth | Register exact `GOOGLE_REDIRECT_URI` (`http://localhost:5000/api/google/callback`) under Authorised redirect URIs in Google Cloud Console. |
| `Expired or invalid OAuth state` | Click **Connect Google** again to issue a fresh single-use state token in `GoogleOAuthState`. |
| `Face verification UNAVAILABLE` | Start `uvicorn face_service:app --port 8002` inside `Backend/ml-service`, verify `face-threshold.env` / `FACE_DISTANCE_THRESHOLD`, and check `FACE_SERVICE_URL`. |
| `JWT_SECRET is missing or shorter than 32 characters` | Add a 32+ character random string to `Backend/.env`. |
| `{"success":false,"message":"Route not found"}` in browser | Port `5000` is the API server; open the Vite app at `http://localhost:5173`. |
| PowerShell `&&` error | Windows PowerShell 5.1 uses `;` instead of `&&` between commands. |

---

## Image Links

| Diagram / Screenshot | Path |
|---|---|
| System Architecture Diagram | `docs/images/architecture-pipeline.svg` |
| 6-Stage Footsteps & Analytics Flow | `docs/images/footsteps-data-flow.svg` |
| Pie Chart vs. Donut Chart Analytics | `docs/images/pie-vs-donut-analytics.svg` |
| Dashboard (Light) | `docs/screenshots/dashboard.png` |
| Dashboard (Dark) | `docs/screenshots/dashboard-dark.png` |
| Run Review (Light / Dark) | `docs/screenshots/review.png` / `docs/screenshots/review-dark.png` |
| Candidate Profile / Add Candidate | `docs/screenshots/candidate.png` / `docs/screenshots/add.png` |
| Login / Users | `docs/screenshots/login.png` / `docs/screenshots/users.png` |
| Printable Report / Mobile | `docs/screenshots/report.png` / `docs/screenshots/mobile.png` |
