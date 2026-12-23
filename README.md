# BGV Automation

**Background verification that helps a human reviewer decide faster.** Add a candidate, and the system reads their ID, matches their face to a selfie, finds their public profiles, scores each match and puts the evidence in front of a reviewer, who makes the final call.

[**Live app ↗**](https://background-verification-software.vercel.app) · [Screenshots](#application-screenshots) · [Quick start](#quick-start) · [API reference](#api-reference--live-payloads)

<p align="left">
  <img alt="Node.js 20+" src="https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white" />
  <img alt="Express 5" src="https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white" />
  <img alt="MongoDB" src="https://img.shields.io/badge/MongoDB-Mongoose%209-47A248?logo=mongodb&logoColor=white" />
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black" />
  <img alt="Vite" src="https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white" />
  <img alt="FastAPI Face Match" src="https://img.shields.io/badge/FastAPI-YuNet%20%2B%20SFace-009688?logo=fastapi&logoColor=white" />
  <img alt="Google OAuth" src="https://img.shields.io/badge/Google%20Sheets-OAuth%202.0-34A853?logo=googlesheets&logoColor=white" />
</p>

![BGV Automation dashboard](docs/screenshots/dashboard.png)

## What it does

- **Brings candidates in three ways:** a manual form, a photo or ID upload, or automatic sync from a Google Sheet, with duplicates caught by email, phone and ID number.
- **Checks identity:** reads ID documents with Tesseract OCR and compares the ID photo with a selfie using a Python face-match service (YuNet + SFace).
- **Finds public profiles:** searches 30+ platforms (LinkedIn, GitHub, X, Instagram, Stack Overflow, Kaggle and more) and scores each possible match from 0 to 100, with optional BGE-M3 re-ranking.
- **Keeps a person in charge:** reviewers approve, reject or flag each candidate. Nothing is ever auto-approved.
- **Reports and audits:** an admin dashboard with a verification funnel and charts, status written back to the Google Sheet, and CSV, JSON and PDF exports.
- **Supports many companies:** each company's candidates, users and logs are kept separate.

**Stack:** Node.js, Express 5, MongoDB (Mongoose), React 19, Vite, Python FastAPI, Google Sheets API (OAuth 2.0), Cloudinary. The backend has unit and integration tests that run against an in-memory MongoDB.

![System architecture](docs/images/architecture-pipeline.svg)

---

## Table of Contents

- [Architecture & Pipeline Flow (Mermaid)](#architecture--pipeline-flow-mermaid)
- [Biometric Face Verification & Document OCR (:8002)](#biometric-face-verification--document-ocr-8002)
- [Data Analysis, Pie Chart vs. Donut Chart & Admin Footsteps](#data-analysis-pie-chart-vs-donut-chart--admin-footsteps)
- [Application Screenshots](#application-screenshots)
- [Multi-Company Login & Tenant Isolation](#multi-company-login--tenant-isolation)
- [Google OAuth 2.0, Auto-Fetch Watcher & Sequential Queue](#google-oauth-20-auto-fetch-watcher--sequential-queue)
- [How Identity Matching & Scoring Work](#how-identity-matching--scoring-work)
- [Tech Stack & Project Structure](#tech-stack--project-structure)
- [Quick Start](#quick-start)
- [Configuration Reference](#configuration-reference)
- [API Reference & Live Payloads](#api-reference--live-payloads)
- [Testing, Face Calibration & Benchmarks](#testing-face-calibration--benchmarks)
- [Performance & Cost Controls](#performance--cost-controls)
- [Deploy on Render](#deploy-on-render)
- [Troubleshooting](#troubleshooting)
- [Visual Assets & Image Index](#visual-assets--image-index)

---

## Architecture & Pipeline Flow (Mermaid)

```mermaid
flowchart LR
    GS[Google Sheet / Manual UI] -->|Auto-Poll or Sync Now| DUP[Company Duplicate Detector]
    DUP -->|New or Updated Rows| Q["Sequential Queue (concurrency = 1)\n#1 -> #2 -> #3"]
    Q --> OCR["Tesseract OCR + SSRF Image Guard"]
    OCR --> FACE["FastAPI Face Match (:8002)\nYuNet Detector + SFace ONNX"]
    FACE --> DISC["30+ Platform Discovery\nTavily + Serper + Enrichment"]
    DISC --> SCORE["Multi-Signal Scoring (0-100)\n+ BGE-M3 ML Re-Rank (:8001)"]
    SCORE --> REV["Human Reviewer Override\nAPPROVE / REJECT / NEEDS_REVIEW"]
    REV --> WB["Google Sheet Status Write-Back\n+ CSV / JSON / PDF Reports"]
    Q & FACE & DISC & REV --> LOG["VerificationLog Audit Footsteps\n& /api/stats Analytics"]
```

---

## Biometric Face Verification & Document OCR (:8002)

![Biometric Face Verification & OCR Flow](docs/images/face-verification-flow.jpg)

Candidates uploaded manually or ingested with `ID Document URL` / `Selfie URL` columns undergo SSRF-guarded download, OCR extraction, and pairwise biometric verification:

| Component | File | Port / Engine | What It Does |
|---|---|---|---|
| **Face Verification Microservice** | `Backend/ml-service/face_service.py` | `:8002` (FastAPI + OpenCV ONNX) | Runs `YuNet` (`yunet.onnx`) face detection (enforces **exactly 1 face** per image), aligns & crops portraits, extracts 128-D embeddings via `SFace` (`sface.onnx`), and computes cosine similarity & normalized distance |
| **Calibration & Threshold Tool** | `Backend/ml-service/calibrate_face.py` | Python CLI | Evaluates labeled same-person vs different-person pairs (`generate_eval_dataset.py`) and outputs a validated threshold to `Backend/ml-service/face-threshold.env` |
| **Document & Face Bridge** | `Backend/services/documentVerification.service.js` | Node.js + `tesseract.js` | Validates URLs against private IP ranges & open redirects, runs OCR text extraction, sends multipart images to `/compare`, saves bounding boxes (`face_boxes`), and logs `DOCUMENT_VERIFIED` + `FACE_VERIFIED` footsteps |

### Face Verification States & `/compare` Response

| Status | Meaning / Trigger | Queue & Write-Back Behavior |
|---|---|---|
| `MATCH` | Single face detected in both images and `distance <= FACE_DISTANCE_THRESHOLD` | Green badge + bounding-box overlay (`face-box`) on Candidate UI |
| `MISMATCH` | Both faces detected, but `distance > FACE_DISTANCE_THRESHOLD` | Flags mismatch for reviewer override / rejection |
| `UNUSABLE` | `422` from `/compare`: missing face (`No face detected in selfie`), multiple faces, unsupported image (>5 MB / 16 MP / non-JPEG-PNG-WEBP) | Records exact failure reason on `Candidate` & `SheetSyncLog` row event |
| `UNAVAILABLE` | `503` / network timeout: `:8002` down or uncalibrated threshold | Retried cleanly via exponential backoff without false approval |

Sample `POST http://127.0.0.1:8002/compare` response:

```json
{
  "match": true,
  "confidence_score": 88.42,
  "distance": 0.1158,
  "threshold_used": 0.4,
  "face_detected_id": true,
  "face_detected_selfie": true,
  "errors": [],
  "face_boxes": {
    "ID document": { "x": 0.18, "y": 0.21, "width": 0.24, "height": 0.31, "image_width": 800, "image_height": 500 },
    "selfie": { "x": 0.32, "y": 0.19, "width": 0.35, "height": 0.44, "image_width": 720, "image_height": 960 }
  }
}
```

---

## Data Analysis, Pie Chart vs. Donut Chart & Admin Footsteps

![Pie Chart vs. Donut Chart Analytics](docs/images/pie-vs-donut-charts.jpg)

![6-Stage Pipeline Footsteps & Data Analysis](docs/images/footsteps-data-flow.svg)

Every backend transition emits structured telemetry and audit footsteps surfaced directly in the **Admin Dashboard** (`Frontend/src/pages/Dashboard.jsx`) through live REST APIs:

### 1. Collapsible Quick Panels (Zero Scroll Clutter)
- **Quick panels** burger menu & pill controls toggle **Needs review**, **Recent runs**, and **Admin Footsteps** independently (`localStorage` key `bgv.dashboardPanels`).
- Panels default to **collapsed** on load so KPI cards, Data Analysis, Activity charts, and Pie vs. Donut diagrams stay immediately visible without scrolling through long tables.

### 2. Live Admin Data Analysis (`GET /api/stats?days=14&tz=Asia/Kolkata`)
- **6-Stage Pipeline Footsteps Funnel**: Tracks exact conversion counts and percentages from `Step 1: Candidate Intake` → `Step 2: OCR / Docs Checked` → `Step 3: Face Match Passed` → `Step 4: BGV Runs Started` → `Step 5: Reviewer Sign-Off` → `Step 6: Sheet Write-Back`.
- **Rate KPIs**: Face Match Rate `%`, Clear Run Rate `%`, Sheet Duplicates Caught, and Sheet Write-Backs Pushed.
- **Matplotlib-Inspired Circular Charts (`CircleChart` in `Frontend/src/components/Charts.jsx`)**:
  - **Pie Chart · BGV Run Outcomes**: Solid wedges with `%` labels for `Clear`, `Issue found`, `Inconclusive`, and `Pending / Review`.
  - **Donut Chart · Face & Document Checks**: Ring chart with centered total & hover readout for `Face matched`, `Face mismatch`, `Doc review`, and `Pending / Other`.
- **Time-Series Activity**: 14 / 30 / 90-day runs started per day, human review decisions per day, run statuses, and per-reviewer activity.

### 3. Live Audit Footsteps API (`GET /api/verification-logs/recent`)
Admins can inspect every chronological verification step (`DOCUMENT_VERIFIED`, `FACE_VERIFIED`, `SEARCH_STARTED`, `MATCHING_COMPLETED`, `REVIEWER_APPROVED`, `REVIEWER_REJECTED`, `SHEET_WRITEBACK`, etc.) with actor identity, `previousStatus → newStatus`, candidate link, timestamp, and reviewer notes right inside the Dashboard.

### 4. Hover-Expandable Rail & Two-Color Mixture Themes
- **Hover Icon Rail**: Left sidebar sits at a clean `72px` icon rail and smoothly expands to `248px` on mouse hover with zero text clipping.
- **Light & Dark Two-Color Mixture Palette** (`Frontend/src/index.css`):
  - **Light Theme**: Soft `#EEF2FF → #E0F2FE` pastel mixture with crisp `#FFFFFF` cards, `#E2E8F0` borders, `#0F172A` text, and `#4F46E5`/`#2563EB` accents.
  - **Dark Theme**: Deep `#0B1120 → #15193B` midnight gradient with `#111827`/`#1E293B` elevated cards, `#334155` borders, `#F8FAFC` text, and `#6366F1`/`#38BDF8` accents.

---

## Application Screenshots

_All UI screenshots below use sample demo records._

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

## Multi-Company Login & Tenant Isolation

Every API call (except `GET /api/health`, `POST /api/auth/login`, `POST /api/auth/signup`, and `GET /api/google/callback`) validates `Authorization: Bearer <token>` and binds execution to the session's normalized `companyId`:

- **Normalized Company IDs**: Inputs like `"  acme corp  "` normalize cleanly to `"ACME-CORP"` on signup, login, and workspace switching (`POST /api/auth/switch-company`).
- **Strict Tenant Isolation**: `withCompanyFilter(companyId)` isolates `Candidate`, `BgvRun`, `CandidateMatch`, `SearchResult`, `VerifiedIdentity`, `GoogleConnection`, `SheetImportRow`, `SheetSyncLog`, `VerificationJob`, `VerificationLog`, `/api/stats`, and exports.
- **Role-Based Access Control (RBAC)**:
  - **Reviewer**: Manages company candidates, triggers OCR/face/BGV checks, reviews matches, records overrides, syncs Sheets, pushes status write-back.
  - **Admin**: Everything a Reviewer can do + manages company users (`/users`), deletes records, accesses full Admin Verification Footsteps & Analytics, and switches workspaces if `isSuperAdmin` is granted.
- **Session Safety**: Deactivating a user or resetting/changing a password immediately invalidates existing JWT sessions; the last active company admin cannot be demoted or deactivated.

---

## Google OAuth 2.0, Auto-Fetch Watcher & Sequential Queue

### Setup Guide
1. In **Google Cloud Console → APIs & Services → Credentials**, enable **Google Sheets API** and create an **OAuth 2.0 Client ID** (Web application).
2. Add the exact **Authorised redirect URI**:
   ```text
   http://localhost:5000/api/google/callback
   ```
3. Set `Backend/.env`:
   ```env
   GOOGLE_CLIENT_ID=...
   GOOGLE_CLIENT_SECRET=...
   GOOGLE_REDIRECT_URI=http://localhost:5000/api/google/callback
   GOOGLE_TOKEN_KEY=<64-hex-characters>
   SHEET_SYNC_INTERVAL_MIN=5
   VERIFICATION_QUEUE_CONCURRENCY=1
   SHEET_QUEUE_DELAY_MS=2000
   ```
4. Open **Google Sheet** in the sidebar:
   - Click **Connect Google** (single-use DB-backed `GoogleOAuthState` prevents stale/expired state errors across tabs and `:5173`/`:5174` origins).
   - Paste your Spreadsheet URL or ID, load tabs, set optional write-back tab, pick your auto-fetch interval (`1m`, `2m`, `5m`, `10m`, `30m`), and toggle **Auto-sync** / **Auto-enqueue verification** / **Auto write-back**.

### Key Automation Guarantees
- **Auto-Fetch Watcher (`googleOAuth.pollAutoSyncTick`)**: Polls due `autoSync: true` connections every 30s honoring `pollIntervalMin` / `SHEET_SYNC_INTERVAL_MIN` and records `lastSync` / `nextSync` / errors cleanly.
- **Company-Scoped Duplicate Detection**: Matches existing candidates on `email`, `phone`, or `idNumber` inside `companyId` (`DUPLICATE_LINKED`), filling only blank fields and logging row outcomes in `SheetSyncLog` instead of failing with unhandled `409`s.
- **Number-by-Number Queue (`verificationQueue.service.js`)**: Assigns monotonic `sequenceNumber` values and processes jobs with **`concurrency = 1`** (`#1 → #2 → #3`), honoring `SHEET_QUEUE_DELAY_MS` with automatic retry/backoff (`maxAttempts = 3`).
- **Status Write-Back**: Updates the configured Google Sheet tab automatically upon verification completion or manually via **Push Status to Sheet** (`VERIFIED`, `MISMATCH`, `NEEDS_REVIEW`, match score/confidence, reviewer remarks, and timestamp).

---

## How Identity Matching & Scoring Work

Matching evaluates **identity first**; domain relevance only breaks ties in shortlist ranking.

### Identity Score Breakdown (0–100)

| Evidence Signal | Points | Rules & Normalization |
|---|---|---|
| **Full Name** | 40 | Required; handles word order, middle names, initials, and 1-character typos |
| **Current Employer** | 25 | Normalizes equivalents (`TCS` = `Tata Consultancy Services`, `Pvt. Ltd.` suffixes) |
| **Education** | 13 | Normalizes institution aliases (`IIT` = `Indian Institute of Technology`, campus suffixes) |
| **Location (City / State / Country)** | 12 | City scores highest (`Bangalore` = `Bengaluru`); state/country matches score proportionally |
| **Job Title** | 10 | Equivalent roles recognized (`developer` = `engineer`, `SDE` = `Software Engineer`) |

- Missing data is treated as **unknown** (never penalized).
- Contradicting employer, city, or country subtracts points and can trigger `CONFLICT`.
- Search-discovered URLs are never treated as self-confirming without independent corroborating signals.

### Match Classifications & Parsing

| Status | Meaning |
|---|---|
| `STRONG` | Name matches + at least two independent corroborating signals with zero conflict (`score >= 80`, or name + employer + city >= 90% of max possible) |
| `POSSIBLE` | Name matches + at least one independent signal |
| `REVIEW_REQUIRED` | Plausible candidate needing human confirmation |
| `WEAK` | Name-only match or directory/article page |
| `CONFLICT` | Same name with contradicting employment or location evidence |

`resultMerge.service.js` structures LinkedIn titles (`Name - Title - Company | LinkedIn`), GitHub headers (`user (Full Name) · GitHub`), X/Instagram `@handle` bios, and Facebook `Works at … · Lives in …` snippets.

---

## Tech Stack & Project Structure

| Layer | Technologies |
|---|---|
| **Backend API** | Node.js 20+, Express 5, Mongoose 9 (MongoDB), JWT, Axios, `tesseract.js` |
| **Biometric Face & ML** | Python 3.10+, FastAPI, OpenCV ONNX (`YuNet`, `SFace`), `sentence-transformers` (`BAAI/bge-m3`) |
| **Web Discovery** | Tavily API, Serper (Google) API |
| **Google Sheets** | Google OAuth 2.0 + Google Sheets API v4 (and optional Service Account) |
| **Media Storage** | Cloudinary |
| **Frontend UI** | React 19, Vite 8, React Router 7, CSS Tokens + Custom SVG Charts (`BarChart`, `HBarList`, `CircleChart`) |
| **Tests & Quality** | `node:test`, `mongodb-memory-server`, `pytest`, `oxlint` |

```text
D:\Bgv\Bgv-v11-full\
├── Backend/
│   ├── server.js                          # Express entrypoint (:5000) + auto-sync pollers
│   ├── app.js                             # CORS, JWT auth, tenant guard, route mounting
│   ├── controllers/                       # auth, bgvRun, candidate, candidateMatch, evidence,
│   │                                      # identityGroup, profile, report, searchResult, sheetImport, verificationLog
│   ├── models/                            # User, Candidate, BgvRun, CandidateMatch, SearchResult, VerifiedIdentity,
│   │                                      # GoogleConnection, GoogleOAuthState, SheetImportRow, SheetSyncLog,
│   │                                      # VerificationJob, VerificationLog
│   ├── services/                          # googleOAuth, googleToken, sheetImport, sheetWriteBack,
│   │                                      # verificationQueue (concurrency=1), documentVerification,
│   │                                      # reviewerOverride, candidateExport, candidateSearch, candidateMatch,
│   │                                      # profileEnrichment, verifiedIdentity, verificationLog
│   ├── ml-service/
│   │   ├── face_service.py                # FastAPI YuNet + SFace face verification (:8002)
│   │   ├── calibrate_face.py              # Distance threshold calibrator -> face-threshold.env
│   │   ├── app.py                         # FastAPI BGE-M3 semantic re-ranker (:8001)
│   │   └── requirements-face.txt / requirements.txt
│   ├── tests/                             # node:test suites (140 integration & unit tests)
│   └── benchmark/                         # Offline accuracy & pipeline benchmarks
├── Frontend/
│   └── src/
│       ├── pages/                         # Dashboard (Footsteps, Pie vs Donut), Candidates, CandidateDetail,
│       │                                  # AddCandidate, SheetImport, Runs, RunReview, RunReport, Users, Account, Login
│       ├── components/                    # Charts, FaceVerification, GoogleSheetsConnection, KnownProfiles, ui, Icon
│       ├── layout/                        # Hover-expandable icon rail Sidebar & Topbar
│       ├── api/client.js                  # Axios client with Bearer JWT & error formatting
│       └── utils/theme.js                 # Light/Dark localStorage theme helper
└── docs/
    ├── images/                            # architecture-pipeline.svg, footsteps-data-flow.svg,
    │                                      # pie-vs-donut-analytics.svg, pie-vs-donut-charts.jpg, face-verification-flow.jpg
    └── screenshots/                       # 10 application UI screenshots
```

---

## Quick Start

### 1. Backend API (`:5000`)

```powershell
cd Backend
npm install
Copy-Item .env.example .env
```

Generate cryptographic keys:

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"   # JWT_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # GOOGLE_TOKEN_KEY
```

Minimal `Backend/.env`:

```env
PORT=5000
MONGO_URI=mongodb://127.0.0.1:27017/bgv
JWT_SECRET=<your-64+-char-secret>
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
npm start        # or: npm run dev
```

### 2. Face Verification Service (`:8002`)

```powershell
cd Backend/ml-service
pip install -r requirements-face.txt
uvicorn face_service:app --host 127.0.0.1 --port 8002
```

### 3. BGE-M3 Similarity Service (`:8001`, optional)

```powershell
cd Backend/ml-service
pip install -r requirements.txt
uvicorn app:app --host 127.0.0.1 --port 8001
```

### 4. Frontend App (`:5173`)

```powershell
cd Frontend
npm install
npm run dev
```

Open **http://localhost:5173** and log in with your Company ID, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`.

---

## Configuration Reference

See `Backend/.env.example` for all options:

| Variable | Default | Meaning |
|---|---|---|
| `MONGO_URI` | required | MongoDB URI |
| `JWT_SECRET` | required (32+ chars) | JWT signing secret |
| `TAVILY_API_KEY` / `SERPER_API_KEY` | required (1+) | Web discovery API keys |
| `CORS_ORIGIN` | `http://localhost:5173` | Allowed frontend origins |
| `FACE_SERVICE_URL` | `http://127.0.0.1:8002` | Private FastAPI YuNet/SFace URL |
| `FACE_DISTANCE_THRESHOLD` | calibrated (`face-threshold.env`) | Cosine distance cutoff for face match |
| `ML_SERVICE_URL` | optional (`http://127.0.0.1:8001`) | BGE-M3 similarity service URL |
| `GOOGLE_CLIENT_ID` / `SECRET` / `REDIRECT_URI` / `TOKEN_KEY` | optional | Google OAuth 2.0 credentials |
| `SHEET_SYNC_INTERVAL_MIN` | `5` (`0` = manual for SA) | Auto-sync polling interval in minutes |
| `VERIFICATION_QUEUE_CONCURRENCY` | `1` | Strict sequential worker count (`1` = `#1 → #2 → #3`) |
| `SHEET_QUEUE_DELAY_MS` | `2000` | Inter-candidate queue delay (ms) |
| `CLOUDINARY_CLOUD_NAME` / `API_KEY` / `API_SECRET` | optional | Candidate photo storage |
| `GITHUB_TOKEN` | optional | Higher GitHub API enrichment quota |

---

## API Reference & Live Payloads

Base URL: `http://localhost:5000/api` (protected routes require `Authorization: Bearer <token>`).

| Area | Endpoints |
|---|---|
| **Auth & Companies** | `GET /health` · `POST /auth/signup` · `POST /auth/login` · `GET /auth/me` · `GET /auth/companies` · `POST /auth/switch-company` · `POST /auth/change-password` |
| **Users (Admin)** | `GET /users` · `POST /users` · `PATCH /users/:id` |
| **Admin Data Analysis** | `GET /stats?days=14&tz=Asia/Kolkata` |
| **Verification Footsteps** | `GET /verification-logs/recent?limit=25&action=...` · `GET /verification-logs/run/:bgvRunId` · `GET /verification-logs/candidate/:candidateId` · `GET /verification-logs/:id` |
| **Face & Documents** | `POST /documents/verify/:candidateId` · `POST /documents/batch` · `GET /face-comparisons/...` |
| **Candidates & Overrides** | `GET/POST /candidates` · `GET/PATCH/DELETE /candidates/:id` · `POST /candidates/:id/review` · `POST /candidates/:id/push-sheet` · `GET /candidates/:id/export?format=csv\|json\|pdf` |
| **BGV Runs & Matches** | `GET/POST /bgv-runs` · `GET/PATCH /bgv-runs/:id` · `GET /bgv-runs/:id/report` · `POST /bgv-runs/:id/search` · `POST /bgv-runs/:id/match` · `POST /bgv-runs/:id/renormalize` · `GET/POST /bgv-runs/:id/profiles` · `GET/POST /bgv-runs/:id/final-result` · `PATCH /candidate-matches/:id` |
| **Google OAuth & Sync** | `GET /google/diagnostics` · `GET /google/status` · `POST /google/connect` · `GET /google/callback` · `GET /google/tabs` · `POST /google/source` · `PATCH /google/auto-sync` · `POST /google/sync` · `DELETE /google` |
| **Sheet Import Queue** | `GET /sheet-import/status` · `POST /sheet-import/sync` · `GET /sheet-import/items` · `GET /sheet-import/sync-logs` · `GET /sheet-import/jobs` · `POST /sheet-import/jobs/retry` · `POST /sheet-import/push/:candidateId` · `/confirm` · `/unconfirm` · `/queue/start` · `/queue/retry` · `/queue/cancel` |

### Sample `GET /api/stats?days=14` Payload

```json
{
  "success": true,
  "data": {
    "days": 14,
    "totals": { "candidates": 48, "runs": 42, "auditLogs": 215 },
    "runsByResult": { "CLEAR": 24, "ISSUE_FOUND": 7, "INCONCLUSIVE": 5, "NONE": 6 },
    "analytics": {
      "faceStats": { "match": 31, "mismatch": 4, "unusable": 3, "pending": 10 },
      "documentStats": { "verified": 28, "reviewRequired": 10, "missing": 4, "pending": 6 },
      "queueStats": { "pending": 1, "running": 1, "completed": 38, "failed": 0 },
      "sheetSyncStats": { "syncRuns": 12, "imported": 40, "updated": 5, "skippedDuplicates": 6, "failed": 1, "writeBackPushed": 29 },
      "footstepsFunnel": [
        { "step": 1, "key": "intake", "label": "Candidate Intake", "count": 48, "pct": 100 },
        { "step": 2, "key": "docs", "label": "OCR / Docs Checked", "count": 38, "pct": 79 },
        { "step": 3, "key": "face", "label": "Face Match Passed", "count": 31, "pct": 65 },
        { "step": 4, "key": "bgv", "label": "BGV Runs Started", "count": 42, "pct": 88 },
        { "step": 5, "key": "review", "label": "Reviewer Sign-Off", "count": 36, "pct": 75 },
        { "step": 6, "key": "writeback", "label": "Sheet Write-Back", "count": 29, "pct": 60 }
      ],
      "rates": { "faceMatchRatePct": 82, "docCheckedRatePct": 79, "clearRunRatePct": 57, "writeBackRatePct": 60 }
    }
  }
}
```

---

## Testing, Face Calibration & Benchmarks

```powershell
# 1. Backend tests (140 integration & unit tests using in-memory MongoDB)
cd Backend
npm test

# 2. Matching accuracy & offline benchmarks
node --test tests/match-accuracy.test.js
npm run benchmark:matching
npm run benchmark

# 3. Frontend lint (oxlint) & production build (Vite)
cd Frontend
npm run lint
npm run build

# 4. Python Face Verification calibration & tests
cd Backend/ml-service
python calibrate_face.py
pytest
```

---

## Performance & Cost Controls

- **Provider Budget & Cache**: Shared global search concurrency limit, 6-hour in-memory cache (`PROVIDER_CACHE_TTL_MS`), call-budget caps (`PLATFORM_DISCOVERY_MAX_CALLS`), and automatic reuse of fresh enrichments across re-runs.
- **Sequential Queue Protection**: `VERIFICATION_QUEUE_CONCURRENCY=1` prevents CPU/RAM spikes across simultaneous OCR jobs, `:8002` face inferences, and Google Sheets rate limits.
- **ML Circuit Breaker**: BGE-M3 (`:8001`) degrades gracefully via a breaker (`ML_BREAKER_THRESHOLD`) and falls back to deterministic identity scoring.

---

## Deploy on Render

1. **MongoDB Atlas**: Provision a cluster and set `MONGO_URI`.
2. **Backend Web Service**: Root `Backend`, Build `npm ci --omit=dev`, Start `npm start`, Health Check `/api/health`, `TRUST_PROXY=1`, `CORS_ORIGIN`, `GOOGLE_REDIRECT_URI`, `GOOGLE_TOKEN_KEY`, `FACE_SERVICE_URL`.
3. **Face / ML Service**: Deploy `Backend/ml-service` (`uvicorn face_service:app --host 0.0.0.0 --port $PORT`).
4. **Frontend Static Site**: Root `Frontend`, Build `npm ci && npm run build`, Publish `dist`, `VITE_API_URL=https://<backend-host>/api`, with a `/* -> /index.html` rewrite rule.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `redirect_uri_mismatch` | Verify `GOOGLE_REDIRECT_URI` matches the exact Authorised redirect URI registered in Google Cloud Console (`http://localhost:5000/api/google/callback`). |
| `Expired or invalid OAuth state` | Click **Connect Google** again so a fresh single-use state token is stored in `GoogleOAuthState`. |
| `Face verification UNAVAILABLE` | Start `uvicorn face_service:app --port 8002` in `Backend/ml-service`, check `face-threshold.env` / `FACE_DISTANCE_THRESHOLD`, and verify `FACE_SERVICE_URL`. |
| `JWT_SECRET is missing or shorter than 32 characters` | Add a random 32+ character string to `Backend/.env`. |
| `{"success":false,"message":"Route not found"}` in browser | Port `5000` serves the JSON API only; open the frontend app at `http://localhost:5173`. |
| PowerShell `&&` error | Windows PowerShell 5.1 uses `;` instead of `&&` between statements. |

---

## Visual Assets & Image Index

| Asset | File |
|---|---|
| System Architecture Diagram | [`docs/images/architecture-pipeline.svg`](docs/images/architecture-pipeline.svg) |
| Biometric Face Verification & OCR Flow | [`docs/images/face-verification-flow.jpg`](docs/images/face-verification-flow.jpg) |
| Pie Chart vs. Donut Chart Analytics | [`docs/images/pie-vs-donut-charts.jpg`](docs/images/pie-vs-donut-charts.jpg) |
| 6-Stage Footsteps & Data Flow | [`docs/images/footsteps-data-flow.svg`](docs/images/footsteps-data-flow.svg) |
| SVG Pie vs. Donut Comparison | [`docs/images/pie-vs-donut-analytics.svg`](docs/images/pie-vs-donut-analytics.svg) |
| Dashboard Light / Dark | [`docs/screenshots/dashboard.png`](docs/screenshots/dashboard.png) · [`docs/screenshots/dashboard-dark.png`](docs/screenshots/dashboard-dark.png) |
| Run Review Light / Dark | [`docs/screenshots/review.png`](docs/screenshots/review.png) · [`docs/screenshots/review-dark.png`](docs/screenshots/review-dark.png) |
| Candidate / Add Candidate | [`docs/screenshots/candidate.png`](docs/screenshots/candidate.png) · [`docs/screenshots/add.png`](docs/screenshots/add.png) |
| Login / Users / Report / Mobile | [`docs/screenshots/login.png`](docs/screenshots/login.png) · [`docs/screenshots/users.png`](docs/screenshots/users.png) · [`docs/screenshots/report.png`](docs/screenshots/report.png) · [`docs/screenshots/mobile.png`](docs/screenshots/mobile.png) |