"""Calibrate on one manifest and report held-out results without tuning on test data."""
import argparse
import csv
import json
import hashlib
import cv2
from pathlib import Path
from fastapi import UploadFile
import numpy as np
from face_service import portrait


def read_pairs(manifest):
    rows = []
    cache = {}
    with manifest.open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            if row["is_same_person"].lower() not in {"true", "false"}:
                raise ValueError("is_same_person must be true or false")
            paths = [manifest.parent / row[k] for k in ("id_path", "selfie_path")]
            same = paths[0].parent.parent.name == paths[1].parent.parent.name
            if same != (row["is_same_person"].lower() == "true"):
                raise ValueError("Pair label disagrees with subject folders")
            vectors, errors = [], []
            for path in paths:
                key = str(path.resolve())
                if key not in cache:
                    try:
                        with path.open("rb") as image:
                            cache[key] = portrait(UploadFile(image), path.name)
                    except (ValueError, OSError) as error:
                        cache[key] = str(error)
                value = cache[key]
                if isinstance(value, str):
                    errors.append(value)
                else:
                    vectors.append(value)
            rows.append({**row, "distance": None if errors else
                         1 - float(np.clip(vectors[0] @ vectors[1], -1, 1)),
                         "errors": errors})
    return rows


def metrics(rows, threshold):
    usable = [row for row in rows if row["distance"] is not None]
    genuine = [row for row in usable if row["is_same_person"].lower() == "true"]
    impostor = [row for row in usable if row["is_same_person"].lower() == "false"]
    fa = sum(row["distance"] <= threshold for row in impostor)
    fr = sum(row["distance"] > threshold for row in genuine)
    return dict(pairs=len(rows), usable=len(usable), unusable=len(rows)-len(usable),
                unusable_rate=(len(rows)-len(usable))/len(rows),
                false_accepts=fa, impostor_usable=len(impostor),
                false_rejects=fr, genuine_usable=len(genuine),
                FAR=fa/len(impostor) if impostor else None,
                FRR=fr/len(genuine) if genuine else None)


def evaluate(manifest, test, target, output):
    provenance_path = manifest.parent / "dataset_provenance.json"
    provenance = json.loads(provenance_path.read_text()) if provenance_path.exists() else {}
    calibration, heldout = read_pairs(manifest), read_pairs(test)
    def subjects(rows):
        return {Path(row[key]).parent.parent.name for row in rows for key in ("id_path", "selfie_path")}
    if subjects(calibration) & subjects(heldout):
        raise ValueError("Calibration and test identities overlap")
    if not calibration or not heldout:
        raise ValueError("Both manifests must contain pairs")
    genuine = [r["distance"] for r in calibration if r["distance"] is not None and r["is_same_person"] == "true"]
    impostor = np.sort([r["distance"] for r in calibration if r["distance"] is not None and r["is_same_person"] == "false"])
    if not genuine or len(impostor) == 0:
        raise ValueError("Usable genuine and impostor pairs are required")
    candidates = sorted(set([0.0] + genuine + [float(np.nextafter(x, -np.inf)) for x in impostor if x > 0]))
    valid = [t for t in candidates if 0 <= t < 2 and np.mean(impostor <= t) <= target]
    if not valid:
        raise ValueError("No threshold satisfies the empirical target")
    threshold = max(valid, key=lambda value: (sum(distance <= value for distance in genuine), -value))
    report = dict(threshold=threshold, target_far=target, provenance=provenance,
                  production_validated=False,
                  environment={"opencv": cv2.__version__,
                               "models": {name: hashlib.sha256((Path(__file__).parent / "models" / name).read_bytes()).hexdigest()
                                          for name in ["yunet.onnx", "sface.onnx"]}},
                  calibration=metrics(calibration, threshold),
                  test=metrics(heldout, threshold),
                  by_condition={split: {tag: metrics([r for r in rows if r["condition_tag"] == tag], threshold)
                      for tag in sorted({r["condition_tag"] for r in rows})}
                      for split, rows in [("calibration", calibration), ("test", heldout)]},
                  pairs=calibration+heldout)
    output.with_suffix(".json").write_text(json.dumps(report, indent=2))
    output.write_text(f"FACE_DISTANCE_THRESHOLD={threshold:.17g}\nFACE_THRESHOLD_SOURCE=synthetic_evaluation\n")
    print(json.dumps({k:v for k,v in report.items() if k not in {"pairs", "by_condition"}}, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--test-manifest", type=Path)
    parser.add_argument("--target-far", type=float, required=True)
    parser.add_argument("--output-env", type=Path, default=Path("face-threshold.env"))
    args = parser.parse_args()
    if not 0 <= args.target_far < 1:
        parser.error("FAR must be between 0 and 1")
    evaluate(args.manifest, args.test_manifest or args.manifest.parent / "test_pairs.csv",
             args.target_far, args.output_env)
