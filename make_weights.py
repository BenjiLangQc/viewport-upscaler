"""
Makes youtube-viewport-ai/ai-weights.js from the files in weights, which are unmodified
copies from https://github.com/sb2702/websr. It only writes them as text (base64),
because an extension's scripts can't read other files directly.

    python make_weights.py
"""

import base64
from pathlib import Path

ROOT = Path(__file__).parent
WEIGHTS = ROOT / "weights"
RESULT = ROOT / "youtube-viewport-ai" / "ai-weights.js"
WIDTH = 100  # characters in a line

ABOUT = '''Weights of WebSR's "cnn-xs", "cnn-s", "cnn-m" and "cnn-l" networks, unmodified,
as base64 of the files with those names in weights/websr from
https://github.com/sb2702/websr
'''


def main():
    comment = f"{ABOUT}\n{(WEIGHTS / 'LICENSE').read_text('utf-8').strip()}"
    lines = ['"use strict";', "", "/*"]
    lines += [f" * {line}".rstrip() for line in comment.splitlines()]
    lines += [" */", "const AI_WEIGHTS = {"]
    for name in ("xs", "s", "m", "l"):
        text = base64.b64encode((WEIGHTS / f"cnn-{name}.bin").read_bytes()).decode()
        parts = [f'    "{text[i:i + WIDTH]}"' for i in range(0, len(text), WIDTH)]
        lines += [f"  {name}:", " +\n".join(parts) + ","]
    lines += ["};", ""]
    RESULT.write_text("\n".join(lines), "utf-8", newline="\n")


if __name__ == "__main__":
    main()
