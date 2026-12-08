"use strict";

const crypto = require("crypto");
const axios = require("axios");
const Candidate = require("../models/Candidate");
const { logEvent } = require("./verificationLog.service");

let ocrQueue = Promise.resolve();
function recognize(bytes) {
  const operation = ocrQueue.then(async () => {
    const { createWorker } = require("tesseract.js");
    const worker = await createWorker("eng", 1, {
      langPath:
        process.env.TESSERACT_LANG_PATH ||
        require("path").resolve(__dirname, "../ml-service/models/tessdata"),
      cacheMethod: "none",
      errorHandler: () => {},
    });
    try {
      const { data } = await worker.recognize(bytes);
      return {
        status: data.text.trim() ? "REVIEW_REQUIRED" : "UNUSABLE",
        text: data.text.slice(0, 20000),
        confidence: data.confidence,
      };
    } finally {
      await worker.terminate();
    }
  });
  ocrQueue = operation.catch(() => {});
  return operation;
}

const isHttpUrl = (v) => {
  try {
    const u = new URL(String(v || "").trim());
    return ["http:", "https:"].includes(u.protocol);
  } catch {
    return false;
  }
};

async function verifyCandidate(candidateId, reviewer, { bgvRunId = null } = {}) {
  let stored = await Candidate.findById(candidateId).select("+documentImages +documentGoogleOwner");
  if (!stored) return { status: "MISSING_CANDIDATE", errors: ["Candidate not found"] };

  const hasIdImage = Boolean(stored.documentImages?.idImage?.length);
  const hasSelfie = Boolean(stored.documentImages?.selfie?.length);

  if ((!hasIdImage || !hasSelfie) && (stored.idDocumentUrl || stored.selfieUrl)) {
    const { downloadDocument } = require("./documentDownload.service");
    const downloadErrors = [];
    let idImage = stored.documentImages?.idImage || null;
    let selfie = stored.documentImages?.selfie || null;

    if (!idImage && stored.idDocumentUrl) {
      if (!isHttpUrl(stored.idDocumentUrl)) {
        downloadErrors.push(`Invalid ID image URL: ${String(stored.idDocumentUrl).slice(0, 120)}`);
      } else {
        try {
          idImage = await downloadDocument(stored.idDocumentUrl, stored.documentGoogleOwner);
        } catch (err) {
          downloadErrors.push(`ID document download failed: ${err?.message || "check link and access"}`);
        }
      }
    }

    if (!selfie && stored.selfieUrl) {
      if (!isHttpUrl(stored.selfieUrl)) {
        downloadErrors.push(`Invalid selfie image URL: ${String(stored.selfieUrl).slice(0, 120)}`);
      } else {
        try {
          selfie = await downloadDocument(stored.selfieUrl, stored.documentGoogleOwner);
        } catch (err) {
          downloadErrors.push(`Selfie download failed: ${err?.message || "check link and access"}`);
        }
      }
    }

    if (downloadErrors.length > 0 && !idImage && !selfie) {
      const error = { status: "UNAVAILABLE", errors: downloadErrors };
      await Candidate.updateOne(
        { _id: candidateId, documentVersion: stored.documentVersion },
        { $set: { documentVerification: error } }
      );
      return error;
    }

    if (idImage || selfie) {
      const version = crypto.randomUUID();
      await Candidate.updateOne(
        { _id: candidateId, documentVersion: stored.documentVersion },
        {
          $set: {
            documentImages: { ...(idImage ? { idImage } : {}), ...(selfie ? { selfie } : {}) },
            documentVersion: version,
          },
        }
      );
      stored = await Candidate.findById(candidateId).select("+documentImages");
      if (downloadErrors.length > 0) {
        stored._downloadWarnings = downloadErrors;
      }
    }
  }

  const rawImgs = stored?.documentImages?.toObject ? stored.documentImages.toObject() : stored?.documentImages;
  const idBytes = rawImgs?.idImage || null;
  const selfieBytes = rawImgs?.selfie || null;

  if (!idBytes && !selfieBytes) {
    return { status: "MISSING_DOCUMENTS", errors: ["Upload an ID document and selfie"] };
  }

  let face = null;
  if (idBytes && selfieBytes) {
    const body = new FormData();
    body.append("id_document", new Blob([idBytes]), "id.jpg");
    body.append("selfie", new Blob([selfieBytes]), "selfie.jpg");
    try {
      const response = await axios.post(
        (process.env.FACE_SERVICE_URL || "http://127.0.0.1:8002") + "/compare",
        body,
        {
          timeout: 60000,
          maxRedirects: 0,
          validateStatus: (status) => [200, 422, 503].includes(status),
        }
      );
      face = {
        ...response.data,
        status:
          response.status === 200
            ? response.data.match
              ? "MATCH"
              : "MISMATCH"
            : response.status === 422
              ? "UNUSABLE"
              : "UNAVAILABLE",
      };
    } catch {
      face = {
        status: "UNAVAILABLE",
        match: false,
        distance: null,
        threshold_used: null,
        face_detected_id: false,
        face_detected_selfie: false,
        errors: ["Face service unavailable"],
      };
    }
  } else {
    face = {
      status: "UNAVAILABLE",
      match: false,
      distance: null,
      threshold_used: null,
      face_detected_id: false,
      face_detected_selfie: false,
      errors: [
        ...(stored._downloadWarnings || []),
        !idBytes ? "ID document image missing" : "Selfie image missing for face comparison",
      ],
    };
  }

  let ocr;
  if (idBytes) {
    try {
      ocr = await recognize(idBytes);
    } catch {
      ocr = {
        status: "UNAVAILABLE",
        errors: ["OCR could not decode the image or load the language model"],
      };
    }
  } else {
    ocr = {
      status: "UNAVAILABLE",
      errors: stored._downloadWarnings?.length ? stored._downloadWarnings : ["ID document image missing for OCR"],
    };
  }

  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (ocr.text) {
    const text = normalize(ocr.text);
    ocr.comparisons = ["fullName", "idNumber"]
      .filter((field) => stored[field])
      .map((field) => ({
        field,
        submitted: stored[field],
        foundInDocument: text.includes(normalize(stored[field])),
      }));
  }

  const checkedAt = new Date();
  const version = stored.documentVersion || crypto.randomUUID();
  const result = {
    face: { ...face, checkedAt, checkedBy: reviewer },
    ocr: { ...ocr, checkedAt },
    version,
  };

  await Candidate.updateOne(
    { _id: candidateId, documentVersion: stored.documentVersion },
    {
      $set: {
        faceVerification: result.face,
        documentVerification: result.ocr,
      },
    }
  );

  await logEvent({
    companyId: stored.companyId,
    bgvRun: bgvRunId || undefined,
    candidate: stored._id,
    action: "FACE_VERIFIED",
    newStatus: result.face.status,
    description: `Face check: ${result.face.status}${result.face.errors?.length ? ` (${result.face.errors.join("; ")})` : ""}`,
    performedBy: reviewer || undefined,
    metadata: {
      faceStatus: result.face.status,
      confidence: result.face.confidence_score ?? null,
      ocrStatus: result.ocr.status,
      errors: result.face.errors || [],
    },
  });

  return result;
}

module.exports = { verifyCandidate };
