# BGV Automation — Multi-Tenant Background Verification & Google Sheets Pipeline

Human-in-the-loop background verification platform built with **Node.js + Express 5 + MongoDB**, **React 19 + Vite**, **Python FastAPI** (SFace biometric face comparison & BGE-M3 semantic re-ranking), and **Google OAuth 2.0 Sheets Sync**.

Every action—from automated Google Sheet ingestion, duplicate detection, `#1 → #2 → #3` sequential verification, OCR & face comparison, 30+ platform web discovery, manual reviewer overrides, to Google Sheet status write-back—is logged as structured **audit footsteps** and surfaced live in the **Admin Analytics Dashboard**.

![Architecture & Pipeline](docs/images/architecture-pipeline.svg)

---

## Contents

- [Visual Walkthrough & Screenshots](#visual-walkthrough--screenshots)
- [End-to-End Footsteps & Data Analysis Flow](#end-to-end-footsteps--data-analysis-flow)
- [Core Capabilities](#core-capabilities)
- [Project Structure](#project-structure)
- [Quick Start](#quick-start)
- [Google OAuth 2.0 & Auto-Sync Setup](#google-oauth-20--auto-sync-setup)
- [Configuration Reference](#configuration-reference)
- [Admin Dashboard Analytics & API Reference](#admin-dashboard-analytics--api-reference)
- [Testing & Verification](#testing--verification)
- [Deployment (Render)](#deployment-render)
- [Troubleshooting](#troubleshooting)

---

## Visual Walkthrough & Screenshots

_All screenshots below use sample/demo data._

| Light Theme Dashboard | Dark Theme Dashboard |
|---|---|
| ![Dashboard Light](docs/screenshots/dashboard.png) | ![Dashboard Dark](docs/screenshots/dashboard-dark.png) |

| Run Review & Identity Matching | Run Review (Dark Mode) |
|---|---|
| ![Run Review](docs/screenshots/review.png) | ![Run Review Dark](docs/screenshots/review-dark.png) |

| Candidate Profile & Overrides | Add Candidate |
|---|---|
| ![Candidate Profile](docs/screenshots/candidate.png) | ![Add Candidate](docs/screenshots/add.png) |

| Company ID Login | Admin User Management |
|---|---|
| ![Login](docs/screenshots/login.png) | ![Users](docs/screenshots/users.png) |

| Printable Audit Report (PDF) | Mobile Responsive View |
|---|---|
| ![Verification Report](docs/screenshots/report.png) | <img src="docs/screenshots/mobile.png" alt="Mobile layout" width="260"> |

---

## End-to-End Footsteps & Data Analysis Flow

![Pipeline Footsteps & Data Analysis](docs/images/footsteps-data-flow.svg)

Every candidate record moves through a traceable 6-stage verification pipeline, with each transition persisted in `VerificationLog` and `SheetSyncLog`:

1. **Candidate Intake & Auto-Sync Watcher** — Automated interval polling (`pollAutoSyncTick`, honoring `SHEET_SYNC_INTERVAL_MIN` / connection `pollIntervalMin`) or manual import checks email, phone, and ID numbers within `companyId` to prevent duplicates cleanly.
2. **Number-by-Number Sequential Queue (`concurrency = 1`)** — New or updated rows enter `VerificationJob` with monotonic `sequenceNumber` values and run strictly one-by-one (`#1 → #2 → #3`) with exponential retry/backoff on transient upstream failures.
3. **Document OCR & Biometric Face Verification** — Extracts document text via `tesseract.js` and runs face verification (`ID document` vs. `selfie`) against the FastAPI SFace service (`:8002`, `/compare`).
4. **Web Discovery & Multi-Signal Identity Scoring** — Searches 30+ public platforms via Tavily & Serper, enriches public profiles, scores name/employer/title/location/education signals, and optionally re-ranks via BGE-M3 (`:8001`).
5. **Human-in-the-Loop Review & Overrides** — Reviewers approve/reject matched profiles or record final reviewer overrides (`APPROVE`, `REJECT`, `NEEDS_REVIEW`) with mandatory notes for edge cases.
6. **Google Sheet Write-Back & Audit Exports** — Pushes outcome (`VERIFIED`, `MISMATCH`, `NEEDS_REVIEW`), confidence score, remarks, and timestamp back to the target Google Sheet tab and includes sign-off metadata in CSV, JSON, and printable PDF reports.

---

## Core Capabilities

### 1. Multi-Company Authentication & Data Isolation
- Normalized `companyId` binding across user signup/login (`TRIM` + uppercase slug, e.g. `"Acme Corp"` → `"ACME-CORP"`), JWT payload, and workspace switching (`POST /api/auth/switch-company`).
- Strict `withCompanyFilter(companyId)` tenant scoping across Candidates, BGV runs, Matches, Search results, Google connections, `VerificationJob` queue, `SheetSyncLog`, `VerificationLog` footsteps, `/api/stats`, and exports.

### 2. Google OAuth 2.0, Auto-Fetch Watcher & Status Write-Back
- Single-use database-backed OAuth state tokens (`GoogleOAuthState`) supporting concurrent auth tabs and local origins (`:5173`, `:5174`).
- Configurable auto-fetch interval (`1m`, `2m`, `5m`, `10m`, `30m`), instant toggle (`PATCH /api/google/auto-sync`), live `lastSync`/`nextSync` status, and clear `redirect_uri` diagnostics.
- Manual **Push Status to Sheet** button per candidate plus optional automatic write-back when verification finishes.

### 3. Admin Dashboard Data Analysis & Interactive UI
- **Collapsible Quick Panels**: Burger menu & pill controls for **Needs your review**, **Recent runs**, and **Admin Audit Footsteps** (collapsed by default in `localStorage` to eliminate unnecessary page scrolling).
- **Live Data Analysis via APIs**:
  - **6-Stage Pipeline Footsteps Funnel** (`GET /api/stats` → `analytics.footstepsFunnel`)
  - **Key Rate KPIs**: Face match rate %, Clear run rate %, Sheet duplicates caught, Write-backs pushed
  - **Pie Chart vs. Donut Chart**: Side-by-side interactive circular breakdown of Run Outcomes (`Clear`, `Issue found`, `Inconclusive`, `Pending`) and Identity/Document Checks (`Face matched`, `Face mismatch`, `Doc review`, `Pending`)
  - **Activity Charts**: 14 / 30 / 90-day runs per day, review decisions, status bars, and reviewer throughput
  - **Admin Verification Footsteps Feed** (`GET /api/verification-logs/recent`): Chronological status transitions, actors, candidates, and notes.
- **Collapsible Hover Rail & Two-Color Mixture Themes**: Hover-to-expand `72px → 248px` sidebar plus a topbar Light/Dark theme switcher featuring soft two-color gradients (`#EEF2FF → #E0F2FE` light, `#0B1120 → #15193B` dark).

---

## Project Structure

```
D:\Bgv\Bgv-v11-full\
├── Backend/
│   ├── server.js                          # Express entrypoint (:5000) + OAuth/Sheet polling
│   ├── app.js                             # CORS, JWT auth, tenant middleware, routes
│   ├── controllers/
│   │   ├── auth.controller.js             # Company-scoped signup/login/company-switch
│   │   ├── bgvRun.controller.js           # Runs, search, match, final result
│   │   ├── candidate.controller.js        # CRUD, reviewer override, export, push-sheet
│   │   ├── report.controller.js           # Run reports + /api/stats data analysis & funnel
│   │   ├── sheetImport.controller.js      # Sync status, logs, queue jobs, confirm/retry
│   │   └── verificationLog.controller.js  # Run/candidate/recent audit footsteps endpoints
│   ├── models/                            # User, Candidate, BgvRun, GoogleConnection,
│   │                                      # GoogleOAuthState, SheetSyncLog, VerificationJob, VerificationLog
│   ├── services/
│   │   ├── googleOAuth.service.js         # OAuth 2.0 flow + configurable auto-sync watcher
│   │   ├── googleToken.service.js         # Shared token decryption & write scope helpers
│   │   ├── sheetImport.service.js         # Header mapping, duplicate detection, sync audit logs
│   │   ├── sheetWriteBack.service.js      # Outcome write-back to Google Sheets
│   │   ├── verificationQueue.service.js   # Strict sequential (concurrency = 1) job worker
│   │   ├── documentVerification.service.js# Tesseract OCR + FastAPI face compare bridge
│   │   ├── reviewerOverride.service.js    # Human APPROVE/REJECT/NEEDS_REVIEW audit logger
│   │   ├── candidateSearch.service.js     # 30+ platform discovery & enrichment
│   │   └── candidateMatch.service.js      # Multi-signal identity scoring & ranking
│   ├── ml-service/
│   │   ├── face_service.py                # FastAPI SFace face verification (:8002)
│   │   └── app.py                         # FastAPI BGE-M3 semantic similarity (:8001)
│   └── tests/                             # node:test suites (140+ integration & unit tests)
├── Frontend/
│   └── src/
│       ├── pages/Dashboard.jsx            # Quick panels, 6-stage footsteps, Pie vs Donut charts
│       ├── pages/SheetImport.jsx          # OAuth connection, auto-sync status, sequential queue UI
│       ├── components/Charts.jsx          # BarChart, HBarList, CircleChart (Pie & Donut)
│       ├── components/GoogleSheetsConnection.jsx
│       ├── layout/                        # Hover-expandable icon rail Sidebar & Topbar
│       └── utils/theme.js                 # Light/Dark persistence
└── docs/
    ├── images/                            # Architecture & Data Flow SVG diagrams
    └── screenshots/                       # UI screenshots
```

---

## Quick Start

### Prerequisites
- **Node.js 20+** and npm
- **MongoDB** (local `mongodb://127.0.0.1:27017/bgv` or MongoDB Atlas)
- **Python 3.10+** (for FastAPI Face Verification `:8002` and optional BGE-M3 `:8001`)
- Search API keys: [Tavily](https://tavily.com) and/or [Serper](https://serper.dev)

### 1. Backend API (`:5000`)

```powershell
cd Backend
npm install
Copy-Item .env.example .env
```

Set required environment values in `Backend/.env`:

```env
PORT=5000
MONGO_URI=mongodb://127.0.0.1:27017/bgv
JWT_SECRET=<generate-64-char-hex-secret>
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

### 2. FastAPI Face Verification Service (`:8002`)

```powershell
cd Backend/ml-service
pip install -r requirements-face.txt
uvicorn face_service:app --host 127.0.0.1 --port 8002
```

### 3. Frontend Web App (`:5173`)

```powershell
cd Frontend
npm install
npm run dev
```

Open `http://localhost:5173` (or `:5174`).

---

## Google OAuth 2.0 & Auto-Sync Setup

1. Open [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials), enable **Google Sheets API**, and create an **OAuth 2.0 Client ID** (Web application).
2. Add the exact Authorised Redirect URI:
   ```text
   http://localhost:5000/api/google/callback
   ```
3. Configure `Backend/.env`:
   ```env
   GOOGLE_CLIENT_ID=...
   GOOGLE_CLIENT_SECRET=...
   GOOGLE_REDIRECT_URI=http://localhost:5000/api/google/callback
   GOOGLE_TOKEN_KEY=<64-hex-chars>
   SHEET_SYNC_INTERVAL_MIN=5
   VERIFICATION_QUEUE_CONCURRENCY=1
   SHEET_QUEUE_DELAY_MS=2000
   ```
4. In the **Google Sheet** tab, click **Connect Google**, paste your Spreadsheet URL/ID, pick source/write-back tabs, choose your polling interval (`1–30 min`), and toggle Auto-sync or Auto write-back.

---

## Admin Dashboard Analytics & API Reference

Base URL: `http://localhost:5000/api` (all authenticated endpoints send `Authorization: Bearer <token>` and enforce `companyId` isolation).

| Area | Key Endpoints |
|---|---|
| **Auth & Multi-Company** | `POST /auth/signup` · `POST /auth/login` · `GET /auth/me` · `GET /auth/companies` · `POST /auth/switch-company` · `POST /auth/change-password` |
| **Users (Admin)** | `GET /users` · `POST /users` · `PATCH /users/:id` |
| **Admin Data Analysis & Charts** | `GET /stats?days=14&tz=Asia/Kolkata` — returns `totals`, `daily`, `runsByStatus`, `runsByResult`, `reviewers`, and `analytics` (`footstepsFunnel`, `faceStats`, `documentStats`, `queueStats`, `sheetSyncStats`, `reviewerOverrides`, `rates`) |
| **Admin Verification Footsteps** | `GET /verification-logs/recent?limit=25&action=...` · `GET /verification-logs/run/:bgvRunId` · `GET /verification-logs/candidate/:candidateId` · `GET /verification-logs/:id` |
| **Google OAuth & Auto-Sync** | `GET /google/diagnostics` · `GET /google/status` · `POST /google/connect` · `GET /google/callback` · `GET /google/tabs` · `POST /google/source` · `PATCH /google/auto-sync` · `POST /google/sync` · `DELETE /google` |
| **Sheet Queue & Sync Logs** | `GET /sheet-import/status` · `POST /sheet-import/sync` · `GET /sheet-import/items` · `GET /sheet-import/jobs` · `POST /sheet-import/jobs/retry` · `GET /sheet-import/sync-logs` · `POST /sheet-import/push/:candidateId` |
| **Candidates, OCR & Overrides** | `GET/POST /candidates` · `GET/PATCH/DELETE /candidates/:id` · `POST /candidates/:id/review` · `GET /candidates/:id/export?format=csv\|json\|pdf` · `POST /documents/verify/:candidateId` · `POST /documents/batch` |
| **BGV Runs & Matches** | `GET/POST /bgv-runs` · `GET/PATCH /bgv-runs/:id` · `GET /bgv-runs/:id/report` · `POST /bgv-runs/:id/search` · `POST /bgv-runs/:id/match` · `PATCH /candidate-matches/:id` |

---

## Testing & Verification

### Backend Tests (`node:test` + `mongodb-memory-server`)
```powershell
cd Backend
npm test
```

Covers authentication, multi-company isolation, duplicate handling, Google OAuth state validation, sequential (`concurrency = 1`) job execution ordering, auto-sync polling + deduplication, reviewer overrides, exports, and admin analytics/footsteps APIs.

### Frontend Lint & Build
```powershell
cd Frontend
npm run lint
npm run build
```

---

## Deployment (Render)

1. **MongoDB Atlas**: Provision a cluster and set `MONGO_URI`.
2. **Backend Web Service**: Root Directory `Backend`, Build Command `npm ci --omit=dev`, Start Command `npm start`, Health Check `/api/health`. Set `TRUST_PROXY=1`, `JWT_SECRET`, `CORS_ORIGIN`, `GOOGLE_REDIRECT_URI` (pointing to `https://<backend-host>/api/google/callback`), and API keys.
3. **Frontend Static Site**: Root Directory `Frontend`, Build Command `npm ci && npm run build`, Publish Directory `dist`, Environment `VITE_API_URL=https://<backend-host>/api`, with a `/* -> /index.html` rewrite rule.

---

## Troubleshooting

| Issue | Resolution |
|---|---|
| `redirect_uri_mismatch` during Google OAuth | Ensure `GOOGLE_REDIRECT_URI` matches the exact Authorized Redirect URI registered in Google Cloud Console (`http://localhost:5000/api/google/callback`). |
| `Expired or invalid OAuth state` | Click **Connect Google** again so a fresh single-use state token is issued in `GoogleOAuthState`. |
| `JWT_SECRET is missing or shorter than 32 characters` | Set a 32+ character secret in `Backend/.env`. |
| Face checks report `UNAVAILABLE` | Start `uvicorn face_service:app --port 8002` inside `Backend/ml-service` and verify `FACE_SERVICE_URL`. |

---

## Image Links

| Diagram / Screenshot | Path |
|---|---|
| System Architecture Diagram | `docs/images/architecture-pipeline.svg` |
| 6-Stage Footsteps & Analytics Flow | `docs/images/footsteps-data-flow.svg` |
| Dashboard (Light) | `docs/screenshots/dashboard.png` |
| Dashboard (Dark) | `docs/screenshots/dashboard-dark.png` |
| Run Review | `docs/screenshots/review.png` |
| Candidate Profile | `docs/screenshots/candidate.png` |
| Printable PDF Report | `docs/screenshots/report.png` |
