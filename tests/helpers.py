"""Shared by the tests."""

import numpy as np

# 125 % scaling, as on many laptops: positions fall between device pixels.
SCALED = dict(size=(2400, 1360), scale=1.25)


def options(**values):
    """How Firefox is started for a test; only="webgpu" or "webgl" skips the other."""
    def mark(function):
        function.options = values
        return function
    return mark


def difference(a, b):
    """The largest difference between two pictures, from 0 to 255."""
    assert a.shape == b.shape, f"sizes differ: {a.shape} and {b.shape}"
    return int(np.abs(a - b).max())


def same(a, b):
    return difference(a, b) == 0


def is_shown(firefox):
    return firefox.js("""
        const canvas = document.querySelector("#ytvp-canvas");
        return !!canvas && getComputedStyle(canvas).display !== "none";""")


def layout(firefox):
    """Rectangles as x, y, width, height in device pixels."""
    return firefox.js("""
        const box = (element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return [x, y, width, height].map((value) => value * devicePixelRatio);
        };
        // The video's element can be larger than its picture, which is then centred in it.
        const picture = (video) => {
          const [x, y, width, height] = box(video);
          const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
          const [w, h] = [video.videoWidth * scale, video.videoHeight * scale];
          return [x + (width - w) / 2, y + (height - h) / 2, w, h];
        };
        const canvas = document.querySelector("#ytvp-canvas");
        return {
          canvas: box(canvas),
          pixels: [canvas.width, canvas.height],
          video: picture(document.querySelector("video")),
          window: [innerWidth * devicePixelRatio, innerHeight * devicePixelRatio],
          mode: document.documentElement.getAttribute("data-ytvp"),
        };""")


def check_alignment(firefox):
    """The canvas must cover the video, on whole pixels so that it isn't blurred."""
    assert is_shown(firefox)
    now = layout(firefox)
    assert all(abs(a - b) <= 1.01 for a, b in zip(now["canvas"], now["video"])), now
    assert all(abs(a - b) < 0.05 for a, b in zip(now["canvas"][2:], now["pixels"])), now
    assert all(abs(value - round(value)) < 0.05 for value in now["canvas"]), now
    return now
