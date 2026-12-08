# BGV repository audit and implementation status

Reviewed revision 82c7d7c9186c6d9a018cd3e8cace757d100c459b. Line references describe that checkout.

## Current workflow

React Router mounts the dashboard, candidate detail, Sheets import, run review and report pages in Frontend/src/App.jsx:53. Express mounts its API after JWT authentication in Backend/app.js:61–75. Candidates use Mongoose (Backend/models/Candidate.js:74), uploads use Cloudinary (Backend/controllers/upload.controller.js:13), and the Python FastAPI service encodes candidate and search-result text with BGE-M3 (Backend/ml-service/app.py:20–24,206–227). Sheet rows enter the review and search queue through Backend/routes/sheetImport.routes.js:5–12. The queue currently runs public-profile searches.

## Prioritized engineering checklist

1. **Face verification contract.** Backend/ml-service/app.py:206 expects text. Backend/services/profileImage.service.js:62 fetches profile preview images. Neither path accepts the ID and selfie pair. A separate pairwise comparison route is included in this checkout. Representative calibration and operational testing remain outstanding.
2. **Document inputs and OCR.** Backend/routes/upload.routes.js:10 accepts one image and Backend/controllers/upload.controller.js:13 uploads it with default delivery settings. Add explicitly typed ID and selfie inputs, private storage, controlled retrieval, an OCR provider and field-level review. The comparison route processes submitted bytes in memory.
3. **Sheets authorization and isolation.** Backend/services/sheetImport.service.js:69 reads a deployment-wide source and service account. Before enabling multiple Google accounts, scope source configuration, list queries and queue operations to the authorized connection. At line 350 the listing falls back to an unrestricted row query when no sheet is configured. The existing importer already maps columns, deduplicates records and polls at line 593.
4. **Search completeness.** Backend/services/sheetImport.service.js:350 limits the list before candidate hydration. Searching that page alone can miss valid candidates. Apply filters before pagination, enforce a stable sort and preserve the current review queue separately from document check status.
5. **Remote fetch protection.** Backend/services/profileImage.service.js:62–70 checks a hostname and follows redirects. Verify the resolved address and each redirect before making a connection, or constrain outbound requests through a filtering proxy.
6. **Operational limits.** Backend/services/sheetImport.service.js:389 loads every matching status row for summary counts. Aggregate counts in MongoDB. At line 593 each application process schedules polling. Use a per-connection lease for multi-instance scheduling.
7. **Reviewer workspace and reports.** Frontend/src/pages/RunReport.jsx:62 already supports print/save as PDF for a search run. Add the document comparison, OCR differences and candidate-level exports once those results are stored. Distinguish missing evidence or detection errors from an assessed mismatch.

## Local face service

Run from Backend/ml-service with Python and a virtual environment. Download the YuNet 2023mar and SFace 2021dec ONNX files from the OpenCV Zoo face_detection_yunet and face_recognition_sface model directories. In the same PowerShell session set YUNET_MODEL and SFACE_MODEL to their absolute paths. The Python process reads its environment directly.

    python -m pip install -r requirements.txt
    python -m uvicorn face_service:app --host 127.0.0.1 --port 8002

The authenticated Express endpoint POST /api/face-comparison accepts multipart fields id_document and selfie. It calls the private service at FACE_SERVICE_URL. The score is clipped cosine similarity multiplied by 100. Detection errors return 422, unavailable models or a missing decision threshold return 503. Clients must inspect the HTTP status and errors before using match. The service compares two submitted images. Live capture or presentation-attack detection requires a separate acquisition layer.

## Calibration

Keep a local CSV with columns split,id_subject,selfie_subject,id_document,selfie. Use development or test as the split and relative paths for the images. Include genuine and impostor pairs in both splits. Keep each identity in only one split. Include the actual document types, resolutions, lighting conditions and selfie capture conditions expected in deployment.

    python calibrate_face.py pairs.csv --target-far 0.001

The target above is an example. Set it to the approved operating target. The script selects the largest measured genuine-pair distance satisfying the development false-accept constraint, and reports held-out error counts and unusable pairs. Review counts and uncertainty, including document-specific performance, before exporting FACE_DISTANCE_THRESHOLD to the Python service environment and restarting it.

## Continuation status

The candidate detail page now submits an ID document and selfie to POST /api/face-comparison/candidate/:candidateId. The backend saves faceVerification, including status, timestamps, reviewer, distance, threshold and reasons. Generic candidate edits exclude this server-owned field. Concurrent completion uses request timestamps to prevent an older result replacing a newer saved result. The UI includes a CSV export for this face result.

Calibration accepts --output-env to write the measured threshold. From Backend/ml-service, after configuring YUNET_MODEL and SFACE_MODEL, run the following with your actual manifest and approved FAR.

    python calibrate_face.py C:/data/bgv/pairs.csv --target-far 0.001 --output-env face-threshold.env
    python -m pip install python-dotenv
    python -m uvicorn face_service:app --host 127.0.0.1 --port 8002 --env-file face-threshold.env

The FAR value and path above are examples. The real dataset and operating target have not been supplied. No production threshold has been selected.

Pending work includes automatic document checks within BGV runs, durable document storage, OCR, batch verification, full candidate reports, search-before-pagination, protected remote retrieval, Google OAuth and the complete UI overhaul. Candidate persistence and the UI require integration testing with MongoDB and a running authenticated backend.
