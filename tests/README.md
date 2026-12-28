# Tests

These run the extension in a real Firefox, on local pages that imitate YouTube's and Twitch's players.

You need Firefox, [FFmpeg](https://ffmpeg.org) and Python with NumPy and Pillow:

    pip install numpy pillow

Run everything (about a minute and a half), or only the tests with a word in their name:

    python tests/run.py
    python tests/run.py compare

Most tests run twice: with WebGPU and with the WebGL fallback. WebGPU needs real
windows, which are placed beyond the edge of the screen. If Firefox isn't found, set
the environment variable `FIREFOX` to its full path.

The test videos are FFmpeg's own patterns. They are made on the first run and kept in
`tests/clips`, which isn't part of the repository.

## Speed

    python tests/speed.py

This shows the time per frame, the smoothness at 60 fps and stalls at the start. It
opens a visible window for about a minute and a half. Leave the computer alone
meanwhile, or the numbers will be off.

## What isn't covered

- YouTube and Twitch themselves. The pages only imitate the parts of them that the extension uses.
- How good the picture looks. FFmpeg's patterns say nothing about that: compare real
  footage before changing the automatic levels.
- Other graphics cards, except by running the tests on them.
