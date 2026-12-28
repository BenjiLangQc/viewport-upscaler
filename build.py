"""
Builds the extension: python build.py

1. Makes youtube-viewport-ai/ai-weights.js from the files in weights, which are
   unmodified copies from https://github.com/sb2702/websr. It only writes them as text
   (base64), because an extension's scripts can't read other files directly.
2. Zips youtube-viewport-ai as viewport-upscaler-<version>.zip.
"""

import base64
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).parent
EXTENSION = ROOT / "youtube-viewport-ai"
WEIGHTS = ROOT / "weights"
WIDTH = 100  # characters in a line

ABOUT = '''Weights of WebSR's "cnn-xs", "cnn-s", "cnn-m" and "cnn-l" networks, unmodified,
as base64 of the files with those names in weights/websr from
https://github.com/sb2702/websr
'''


def make_weights():
    comment = f"{ABOUT}\n{(WEIGHTS / 'LICENSE').read_text('utf-8').strip()}"
    lines = ['"use strict";', "", "/*"]
    lines += [f" * {line}".rstrip() for line in comment.splitlines()]
    lines += [" */", "const AI_WEIGHTS = {"]
    for name in ("xs", "s", "m", "l"):
        text = base64.b64encode((WEIGHTS / f"cnn-{name}.bin").read_bytes()).decode()
        parts = [f'    "{text[i:i + WIDTH]}"' for i in range(0, len(text), WIDTH)]
        lines += [f"  {name}:", " +\n".join(parts) + ","]
    lines += ["};", ""]
    (EXTENSION / "ai-weights.js").write_text("\n".join(lines), "utf-8", newline="\n")


def make_zip():
    version = json.loads((EXTENSION / "manifest.json").read_text("utf-8"))["version"]
    path = ROOT / f"viewport-upscaler-{version}.zip"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as file:
        for source in sorted(EXTENSION.iterdir()):
            file.write(source, source.name)
    print(f"Built {path.name}")


if __name__ == "__main__":
    make_weights()
    make_zip()
