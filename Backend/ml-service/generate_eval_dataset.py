"""Generate offline robustness fixtures from 50 locally stored, independently labeled subjects."""
import argparse
import csv
import json
from pathlib import Path

from PIL import Image, ImageEnhance, ImageFilter, ImageDraw

CONDITIONS = ["clean", "low_res_id", "glare", "angle_shift", "lighting_diff",
              "no_face", "multi_face", "corrupt"]


def augment(image, condition):
    if condition == "low_res_id":
        return image.resize((48, 48)).resize(image.size).filter(ImageFilter.GaussianBlur(1))
    if condition == "glare":
        overlay = Image.new("RGBA", image.size)
        ImageDraw.Draw(overlay).ellipse((100, 80, 320, 230), fill=(255, 255, 255, 180))
        return Image.alpha_composite(image.convert("RGBA"), overlay).convert("RGB")
    if condition == "angle_shift":
        return image.rotate(17, resample=Image.Resampling.BICUBIC, fillcolor=(180, 180, 180))
    if condition == "lighting_diff":
        return ImageEnhance.Brightness(image).enhance(.45)
    if condition == "no_face":
        return Image.new("RGB", image.size, "gray")
    if condition == "multi_face":
        result = Image.new("RGB", (1024, 512), "gray")
        result.paste(image, (0, 0))
        result.paste(image, (512, 0))
        return result
    return image.copy()


def generate(output, source):
    output.mkdir(parents=True, exist_ok=True)
    sources = sorted(path for path in source.iterdir() if path.is_dir())
    if len(sources) < 50 or any(len(list(path.glob("*.jpg"))) < 2 for path in sources[:50]):
        raise ValueError("Provide 50 subject folders, each with two different photographs")
    subject_sources = {}
    source_index = 0
    for split, prefix, subjects, genuine, impostor in [
        ("calibration", "CAL", 22, 40, 58), ("test", "TST", 28, 38, 43)
    ]:
        images = {}
        for number in range(1, subjects + 1):
            subject = f"{prefix}_{number:03}"
            folder = sources[source_index]
            source_index += 1
            photos = sorted(folder.glob("*.jpg"))
            image = Image.open(photos[0]).convert("RGB").resize((512, 512))
            selfie = Image.open(photos[1]).convert("RGB").resize((512, 512))
            images[subject] = image
            subject_sources[subject] = folder.name
            for kind, photo in [("id", image), ("selfie", selfie)]:
                directory = output / split / subject / kind
                directory.mkdir(parents=True, exist_ok=True)
                photo.save(directory / "clean.jpg")
        rows = []
        names = list(images)
        for index in range(genuine + impostor):
            same = index < genuine
            subject = names[index % subjects]
            other = subject if same else names[(index + 1 + index // subjects) % subjects]
            condition = CONDITIONS[index % len(CONDITIONS)]
            id_path = Path(split) / subject / "id" / f"{index:03}_{condition}.jpg"
            selfie_path = Path(split) / other / "selfie" / "clean.jpg"
            if condition == "corrupt":
                (output / id_path).write_bytes(b"deliberately invalid image bytes")
            else:
                augment(images[subject], condition).save(output / id_path)
            rows.append(dict(pair_id=f"{prefix}_PAIR_{index+1:03}", split=split,
                             id_path=id_path.as_posix(), selfie_path=selfie_path.as_posix(),
                             is_same_person=str(same).lower(), condition_tag=condition,
                             expected_outcome="UNUSABLE" if condition in ["no_face", "multi_face", "corrupt"]
                             else "MATCH" if same else "MISMATCH"))
        with (output / f"{split}_pairs.csv").open("w", newline="", encoding="utf-8") as stream:
            writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
            writer.writeheader()
            writer.writerows(rows)
    metadata = dict(synthetic_augmentations=True, identity_labels_disjoint=True, source_count=50,
                    subjects=subject_sources, source="LFW sample photographs",
                    limitation="Augmented public face photographs. Government ID and live-capture accuracy remain unvalidated.")
    (output / "dataset_provenance.json").write_text(json.dumps(metadata, indent=2))
    print(json.dumps({"calibration_pairs": 98, "test_pairs": 81, **metadata}, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, default=Path(__file__).parent / "source_faces")
    parser.add_argument("--output", type=Path, default=Path(__file__).parent / "data")
    args = parser.parse_args()
    generate(args.output, args.source_dir)
