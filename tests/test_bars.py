"""Cropping black bars, in a window wider than the video."""

import time

from helpers import options

WIDE = dict(size=(2400, 1100))


def is_cropped(firefox):
    return firefox.js("return document.documentElement.hasAttribute('data-ytvp-box')")


def open_wide(firefox, clip):
    firefox.set(enabled=True)
    firefox.open(clip)


@options(**WIDE)
def test_bars_of_a_film_are_cropped(firefox):
    open_wide(firefox, "bars-film.webm")
    firefox.wait_for("document.documentElement.hasAttribute('data-ytvp-box')", 8)
    time.sleep(0.5)
    video, canvas, window = firefox.js("""
        const box = (element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return [x, y, width, height];
        };
        return [box(document.querySelector("video")), box(document.querySelector("#ytvp-canvas")),
                [innerWidth, innerHeight]];""")
    film = 1 - 2 * 139 / 1080
    scale = min(window[0] / 1920, window[1] / (1080 * film))
    assert abs(video[2] - 1920 * scale) < 12, (video, window)
    assert abs(video[0] + video[2] / 2 - window[0] / 2) <= 1, (video, window)
    assert abs(video[1] + video[3] / 2 - window[1] / 2) <= 2, (video, window)
    assert all(abs(a - b) <= 1 for a, b in zip(video, canvas)), (video, canvas)

    firefox.key("b")
    assert not is_cropped(firefox) and firefox.toast() == "Black bars stay"


@options(**WIDE)
def test_bars_are_given_up_once_something_is_in_them(firefox):
    open_wide(firefox, "bars-given-up.webm")
    firefox.wait_for("document.documentElement.hasAttribute('data-ytvp-box')", 8)
    firefox.wait_for("document.querySelector('video').currentTime > 10")
    assert not is_cropped(firefox)
    # The rest of this video stays as it is, even when it starts again.
    firefox.js("document.querySelector('video').currentTime = 0")
    time.sleep(3.5)
    assert not is_cropped(firefox)


@options(**WIDE)
def test_bars_around_a_title_are_left_alone(firefox):
    open_wide(firefox, "bars-title.webm")
    for _ in range(12):
        time.sleep(0.5)
        assert not is_cropped(firefox)
