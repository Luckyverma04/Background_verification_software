import io
import json
import sys
import unittest
from pathlib import Path
from fastapi.testclient import TestClient
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from face_service import app

ROOT = Path(__file__).resolve().parents[1]
class EvaluationTests(unittest.TestCase):
    def test_default_threshold_and_structured_decision(self):
        report = json.loads((ROOT / "face-threshold.json").read_text())
        pair = next(pair for pair in report["pairs"] if pair["distance"] is not None)
        files = {name: (Path(pair[key]).name, (ROOT / "data" / pair[key]).read_bytes())
                 for name, key in [("id_document", "id_path"), ("selfie", "selfie_path")]}
        response = TestClient(app).post("/compare", files=files)
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["threshold_used"], report["threshold"])
        self.assertEqual(result["match"], result["distance"] <= result["threshold_used"])
        self.assertFalse(result["production_validated"])
    def test_bad_inputs_are_unusable(self):
        report = json.loads((ROOT / "face-threshold.json").read_text())
        for condition in ["no_face", "multi_face", "corrupt"]:
            pair = next(pair for pair in report["pairs"] if pair["condition_tag"] == condition)
            files = {name: (Path(pair[key]).name, (ROOT / "data" / pair[key]).read_bytes())
                     for name, key in [("id_document", "id_path"), ("selfie", "selfie_path")]}
            response = TestClient(app).post("/compare", files=files)
            self.assertEqual(response.status_code, 422)
            self.assertTrue(response.json()["errors"])
    def test_pairs_and_disjoint_subjects(self):
        import csv
        def rows(name):
            with (ROOT / "data" / name).open(newline="") as stream:
                return list(csv.DictReader(stream))
        calibration, test = rows("calibration_pairs.csv"), rows("test_pairs.csv")
        self.assertEqual(len(calibration), 98)
        self.assertEqual(len(test), 81)
        self.assertEqual(sum(row["is_same_person"] == "true" for row in calibration), 40)
        self.assertEqual(sum(row["is_same_person"] == "true" for row in test), 38)
        subjects = lambda pairs: {Path(row[key]).parent.parent.name for row in pairs for key in ["id_path", "selfie_path"]}
        self.assertEqual(len(subjects(calibration)), 22)
        self.assertEqual(len(subjects(test)), 28)
        self.assertFalse(subjects(calibration) & subjects(test))
if __name__ == "__main__":
    unittest.main()
