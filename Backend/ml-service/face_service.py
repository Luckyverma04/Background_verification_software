"""Pairwise verification service. Bind to loopback behind the authenticated API."""
import io
import os
import threading
from functools import lru_cache
from pathlib import Path

# Explicit process configuration takes precedence over the generated local file.
threshold_file = Path(__file__).with_name("face-threshold.env")
if threshold_file.exists():
    for line in threshold_file.read_text().splitlines():
        key, separator, value = line.partition("=")
        if separator and key in {"FACE_DISTANCE_THRESHOLD", "FACE_THRESHOLD_SOURCE"}:
            os.environ.setdefault(key, value)

import cv2
import numpy as np
from fastapi import FastAPI, File, UploadFile
from fastapi.responses import JSONResponse
from PIL import Image, ImageOps, UnidentifiedImageError

app = FastAPI()
inference = threading.Lock()
MAX_BYTES = 5 * 1024 * 1024


@lru_cache(maxsize=1)
def models():
    detector = cv2.FaceDetectorYN.create(os.environ.get("YUNET_MODEL") or str(Path(__file__).parent / "models/yunet.onnx"), "", (640, 640))
    recognizer = cv2.FaceRecognizerSF.create(os.environ.get("SFACE_MODEL") or str(Path(__file__).parent / "models/sface.onnx"), "")
    return detector, recognizer


def portrait(upload, label, details=None):
    raw = upload.file.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError(f"{label} exceeds 5 MB")
    try:
        with Image.open(io.BytesIO(raw)) as image:
            if image.format not in {"JPEG", "PNG", "WEBP"} or image.width * image.height > 16000000:
                raise ValueError(f"Unsupported image size or format for {label}")
            rgb = ImageOps.exif_transpose(image).convert("RGB")
    except (OSError, UnidentifiedImageError, Image.DecompressionBombError) as exc:
        raise ValueError(f"Cannot decode {label}") from exc
    rgb.thumbnail((1920, 1920))
    frame = cv2.cvtColor(np.asarray(rgb), cv2.COLOR_RGB2BGR)
    detector, recognizer = models()
    h, w = frame.shape[:2]
    detector.setInputSize((w, h))
    _, faces = detector.detect(frame)
    if faces is None or len(faces) == 0:
        raise ValueError(f"No face detected in {label}")
    if len(faces) != 1:
        raise ValueError(f"Multiple faces found in {label}")
    face = faces[0]
    x, y, width, height = face[:4]
    if details is not None:
        details[label] = dict(x=float(x / w), y=float(y / h),
                             width=float(width / w), height=float(height / h),
                             image_width=w, image_height=h)
    left, top = max(0, int(x - width * .25)), max(0, int(y - height * .25))
    crop = frame[top:min(h, int(y + height * 1.25)), left:min(w, int(x + width * 1.25))]
    local = face.copy()
    local[[0, 4, 6, 8, 10, 12]] -= left
    local[[1, 5, 7, 9, 11, 13]] -= top
    aligned = recognizer.alignCrop(crop, local)
    vector = recognizer.feature(aligned).flatten()
    norm = np.linalg.norm(vector)
    if not np.isfinite(norm) or norm == 0:
        raise ValueError(f"Unusable face embedding for {label}")
    return vector / norm


@app.post("/compare")
def compare(id_document: UploadFile = File(...), selfie: UploadFile = File(...)):
    result = dict(match=False, confidence_score=None, distance=None, threshold_used=None,
                  face_detected_id=False, face_detected_selfie=False, errors=[], face_boxes={})
    with inference:
        vectors = []
        try:
            for upload, label, flag in [(id_document, "ID document", "face_detected_id"),
                                        (selfie, "selfie", "face_detected_selfie")]:
                try:
                    vectors.append(portrait(upload, label, result["face_boxes"]))
                    result[flag] = True
                except ValueError as error:
                    result["errors"].append(str(error))
        except (KeyError, cv2.error):
            result["errors"].append("Face model unavailable")
            return JSONResponse(result, status_code=503)
    if result["errors"]:
        return JSONResponse(result, status_code=422)
    similarity = float(np.clip(vectors[0] @ vectors[1], -1, 1))
    result.update(distance=1 - similarity, confidence_score=round(100 * max(0, similarity), 2))
    try:
        threshold = float(os.environ["FACE_DISTANCE_THRESHOLD"])
        if not np.isfinite(threshold) or not 0 <= threshold < 2:
            raise ValueError()
    except (KeyError, ValueError):
        result["errors"].append("A validated cosine distance threshold is required")
        return JSONResponse(result, status_code=503)
    result.update(threshold_used=threshold, match=result["distance"] <= threshold,
                  threshold_source=os.environ.get("FACE_THRESHOLD_SOURCE", "configured"),
                  production_validated=False)
    return result
