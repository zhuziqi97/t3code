"""Copy only manually named XCTest screenshots, never the automatic interaction captures."""
import json
import pathlib
import re
import shutil
import sys

suite, source, output = sys.argv[1:]
root = pathlib.Path(source)
required = {
    "Smoke": {"home", "address", "pairing", "settings", "authorization", "final"},
    "Share": {"share-extension", "share-result"},
    "Business": {"business-safe-file-a", "business-safe-file-b", "business-safe-written-b", "business-safe-return-a"},
}[suite]
found = set()
for test in json.loads((root / "manifest.json").read_text()):
    for item in test["attachments"]:
        suggested = item.get("suggestedHumanReadableName", "")
        for label in required:
            if not re.fullmatch(re.escape(label) + r"(?:_[^.]+)?(?:\.png)?", suggested):
                continue
            image = root / item["exportedFileName"]
            if image.parent != root or label in found:
                raise ValueError("Unexpected screenshot path or duplicate label")
            with image.open("rb") as f:
                if f.read(8) != b"\x89PNG\r\n\x1a\n":
                    raise ValueError("Expected an XCTest PNG")
            shutil.copyfile(image, pathlib.Path(output) / (label + ".png"))
            found.add(label)
if found != required:
    sys.exit("Missing XCTest screenshots: " + ", ".join(sorted(required - found)))
