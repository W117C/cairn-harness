#!/usr/bin/env python3
import hashlib
import json
from collections import Counter
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[4]
CACHE = ROOT / "apps/desktop/.cache"
OUT = ROOT / "apps/desktop/outputs/claude-parity-p2-reference-2026-11-27"
SOURCES = {
    "light": CACHE / "claude-parity-reference-raw/debug-session-en-light.png",
    "dark": CACHE / "claude-parity-reference-raw-dark/session-en-dark.png",
}
COMMON_RECTS = [
    {"x": 200, "y": 20, "width": 565, "height": 22, "reason": "private-session-title"},
    {"x": 14, "y": 300, "width": 230, "height": 210, "reason": "private-sidebar-sessions"},
    {"x": 14, "y": 700, "width": 180, "height": 20, "reason": "private-account"},
    {"x": 780, "y": 120, "width": 210, "height": 55, "reason": "private-project-path"},
    {"x": 250, "y": 700, "width": 755, "height": 22, "reason": "private-composer-metadata"},
]
CONTENT_REGIONS = {
    "private-sidebar-row": (14, 50, 244, 732),
    "private-header-row": (200, 0, 765, 95),
    "private-transcript-row": (244, 95, 765, 630),
    "private-context-row": (765, 50, 1005, 732),
    "private-composer-row": (250, 630, 1005, 700),
}


def content_row_rects(im, region, reason):
    x0, y0, x1, y1 = region
    rows = []
    for y in range(y0, y1):
        colors = [im.getpixel((x, y)) for x in range(x0 + 5, x1 - 5)]
        background = Counter(colors).most_common(1)[0][0]
        changed = sum(max(abs(color[i] - background[i]) for i in range(3)) > 6 for color in colors)
        rows.append(changed >= 1)
    rects = []
    start = None
    for index, occupied in enumerate(rows + [False]):
        if occupied and start is None:
            start = index
        elif not occupied and start is not None:
            rects.append({"x": x0, "y": y0 + start, "width": x1 - x0, "height": index - start, "reason": reason})
            start = None
    return rects


def rects_for(im):
    rects = list(COMMON_RECTS)
    for reason, region in CONTENT_REGIONS.items():
        rects.extend(content_row_rects(im, region, reason))
    return rects

CROPS = {
    "session-derived": (0, 0, 1005, 732),
    "composer-derived": (250, 630, 1005, 732),
    "context-derived": (765, 50, 1005, 732),
    "message-user-derived": (450, 130, 765, 240),
    "message-assistant-derived": (450, 225, 765, 440),
    "tool-step-derived": (450, 430, 765, 570),
    "context-environment-derived": (765, 50, 1005, 230),
    "context-details-derived": (765, 225, 1005, 540),
    "connectors-derived": (765, 540, 1005, 732),
}
DERIVED_STATES = {
    "session-derived": "session-shell",
    "composer-derived": "composer-empty",
    "context-derived": "context-shell",
    "message-user-derived": "message-user",
    "message-assistant-derived": "message-assistant",
    "tool-step-derived": "tool-step",
    "context-environment-derived": "context-environment",
    "context-details-derived": "context-details",
    "connectors-derived": "connectors",
}
LEGACY_ARTIFACTS = [
    ("model-selector", "model-menu"),
    ("permissions-menu", "permissions-menu"),
    ("add-menu", "add-menu"),
    ("home-shell", "home"),
]
COMPUTED_SOURCE = "P0 sealed screenshot plus sealed 6.28899.6 CSS; runtime computed-style probe unavailable after auto-update"
GAPS = [
    {"state": "composer-running", "reason": "No sealed 6.28899.6 running or queued Composer capture survives.", "blocking": ["P2 Task 3"]},
    {"state": "composer-loading", "reason": "No sealed 6.28899.6 Composer loading capture survives.", "blocking": ["P2 Task 3"]},
    {"state": "composer-error", "reason": "No sealed 6.28899.6 Composer error capture survives.", "blocking": ["P2 Task 3"]},
    {"state": "composer-notice", "reason": "No sealed 6.28899.6 Composer notice capture survives.", "blocking": ["P2 Task 3"]},
    {"state": "composer-queue", "reason": "No sealed 6.28899.6 queued-message capture survives.", "blocking": ["P2 Task 3"]},
    {"state": "composer-ime", "reason": "No sealed 6.28899.6 IME composition capture survives.", "blocking": ["P2 Task 3"]},
    {"state": "approval-required", "reason": "No sealed readable 6.28899.6 approval-required capture survives.", "blocking": ["P2 Task 3", "P2 Task 4"]},
    {"state": "conversation-loading", "reason": "No sealed 6.28899.6 conversation loading capture survives.", "blocking": ["P2 Task 4"]},
    {"state": "conversation-error", "reason": "No sealed 6.28899.6 conversation error capture survives.", "blocking": ["P2 Task 4"]},
    {"state": "context-loading", "reason": "No sealed 6.28899.6 Context loading capture survives.", "blocking": ["P2 Task 5"]},
    {"state": "context-error", "reason": "No sealed 6.28899.6 Context error capture survives.", "blocking": ["P2 Task 5"]},
    {"state": "environment-folder-worktree-variants", "reason": "The sealed capture proves one Environment state but not Folder or Worktree variants.", "blocking": ["P2 Task 5"]},
    {"state": "connectors-connected", "reason": "The sealed capture proves the disconnected/reconnect state only.", "blocking": ["P2 Task 5"]},
    {"state": "post-send-suggestions", "reason": "P0 home evidence is pre-send and does not prove the post-send suggestion region.", "blocking": ["P2 Task 6"]},
    {"state": "responsive-narrow", "reason": "No sealed 6.28899.6 narrow-window capture survives.", "blocking": ["P2 Task 7"]},
    {"state": "runtime-computed-styles", "reason": "Stored screenshots and CSS do not provide runtime computed-style records for Composer, conversation, or Context states.", "blocking": ["P2 Task 3", "P2 Task 4", "P2 Task 5", "P2 Task 6", "P2 Task 7"]},
]


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def remove_grid(im):
    px = im.load()
    width, height = im.size
    for y in range(height):
        for x in range(width):
            r, g, b = px[x, y]
            if r <= 180 or g >= 120 or b >= 120:
                continue
            left = x - 1
            while left >= 0 and (lambda c: c[0] > 180 and c[1] < 120 and c[2] < 120)(px[left, y]):
                left -= 1
            right = x + 1
            while right < width and (lambda c: c[0] > 180 and c[1] < 120 and c[2] < 120)(px[right, y]):
                right += 1
            if left >= 0 and right < width:
                a, b = px[left, y], px[right, y]
                px[x, y] = tuple((a[i] + b[i]) // 2 for i in range(3))
            elif left >= 0:
                px[x, y] = px[left, y]
            elif right < width:
                px[x, y] = px[right, y]
            else:
                px[x, y] = (255, 255, 255)


def crop_rects(box, rects):
    x0, y0, x1, y1 = box
    out = []
    for rect in rects:
        left, top = max(x0, rect["x"]), max(y0, rect["y"])
        right, bottom = min(x1, rect["x"] + rect["width"]), min(y1, rect["y"] + rect["height"])
        if left < right and top < bottom:
            out.append({**rect, "x": left - x0, "y": top - y0, "width": right - left, "height": bottom - top})
    return out


def artifact_record(path, mask_path, theme, state, source_box, provenance):
    with Image.open(path) as image:
        width, height = image.size
    return {
        "id": state,
        "state": state,
        "path": str(path.relative_to(OUT)),
        "sha256": sha256(path),
        "width": width,
        "height": height,
        "theme": theme,
        "language": "en-US",
        "masks": [str(mask_path.relative_to(OUT))],
        "maskSha256": sha256(mask_path),
        "boxes": [{"x": 0, "y": 0, "width": width, "height": height, "label": "artifact-crop"}],
        "sourceBox": {"x": source_box[0], "y": source_box[1], "width": source_box[2] - source_box[0], "height": source_box[3] - source_box[1]},
        "computed": {"source": COMPUTED_SOURCE, "values": None},
        "provenance": provenance,
    }


def write_manifest(summary):
    artifacts = []
    for state, stem in LEGACY_ARTIFACTS:
        for theme in SOURCES:
            path = OUT / "screenshots" / f"{stem}-en-{theme}.png"
            mask_path = OUT / "masks" / f"{stem}-en-{theme}.json"
            mask = json.loads(mask_path.read_text())
            mask.setdefault("schemaVersion", 1)
            mask.setdefault("source", str(path.relative_to(ROOT)))
            mask.setdefault("sourceSha256", sha256(path))
            mask.setdefault("derivation", "sealed-P0 privacy mask")
            mask_path.write_text(json.dumps(mask, indent=2) + "\n")
            artifacts.append(artifact_record(path, mask_path, theme, state, (0, 0, 1005, 732), "sealed-P0"))
    for item in summary:
        path = OUT / item["path"]
        mask_path = OUT / item["mask"]
        state = DERIVED_STATES[item["id"]]
        artifacts.append(artifact_record(path, mask_path, item["theme"], state, item["box"], "derived-from-sealed-P0-raw-session"))
    manifest = {
        "schemaVersion": 1,
        "version": "6.28899.6",
        "bundleId": "com.anthropic.claudefordesktop",
        "asarSha256": "4407fe8e7abe8452785b327ca68a6d0393c7c924391d94bccc73feef34e4c060",
        "rendererCssSha256": "e86d7f2286cc17f33816a5f2a2012a69fa0921d112ad2d774ec31b1e94fdd140",
        "capturedAt": "2026-11-25T03:39:20.966Z",
        "coverage": "working-tree-derived-from-sealed-P0",
        "sourceNote": "Only sealed P0 6.28899.6 artifacts are reused. The installed 7.37095.0 app was not captured or used as a baseline.",
        "artifacts": artifacts,
        "gaps": GAPS,
    }
    (OUT / "reference-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    (OUT / "gaps.json").write_text(json.dumps({"schemaVersion": 1, "version": "6.28899.6", "gaps": GAPS}, indent=2) + "\n")
    return manifest


def main():
    (OUT / "screenshots").mkdir(parents=True, exist_ok=True)
    (OUT / "masks").mkdir(parents=True, exist_ok=True)
    summary = []
    for theme, source in SOURCES.items():
        im = Image.open(source).convert("RGB")
        if theme == "light":
            remove_grid(im)
        fill = (230, 230, 230) if theme == "light" else (48, 48, 48)
        rects = rects_for(im)
        for rect in rects:
            im.paste(fill, (rect["x"], rect["y"], rect["x"] + rect["width"], rect["y"] + rect["height"]))
        for name, box in CROPS.items():
            stem = f"{name}-en-{theme}"
            image_path = OUT / "screenshots" / f"{stem}.png"
            mask_path = OUT / "masks" / f"{stem}.json"
            im.crop(box).save(image_path)
            mask = {
                "schemaVersion": 1,
                "source": str(source.relative_to(ROOT)),
                "sourceSha256": sha256(source),
                "derivation": "remove red measurement grid; mask private/dynamic content rows only; crop",
                "rectangles": crop_rects(box, rects),
            }
            mask_path.write_text(json.dumps(mask, indent=2) + "\n")
            summary.append({
                "id": name,
                "theme": theme,
                "path": str(image_path.relative_to(OUT)),
                "sha256": sha256(image_path),
                "width": box[2] - box[0],
                "height": box[3] - box[1],
                "mask": str(mask_path.relative_to(OUT)),
                "maskSha256": sha256(mask_path),
                "sourceSha256": sha256(source),
                "box": list(box),
            })
    (OUT / "derived-artifacts.json").write_text(json.dumps(summary, indent=2) + "\n")
    manifest = write_manifest(summary)
    print(json.dumps({"artifacts": len(summary), "manifestArtifacts": len(manifest["artifacts"]), "gaps": len(manifest["gaps"]), "sources": {k: sha256(v) for k, v in SOURCES.items()}}, indent=2))


if __name__ == "__main__":
    main()
