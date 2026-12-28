"""The split comparison with the original."""

import time

from firefox import RIGHT
from helpers import same

LEFT_HALF = (slice(100, 900), slice(100, 850))
RIGHT_HALF = (slice(100, 900), slice(1070, 1800))


def divider(firefox):
    return firefox.js("""
        const { x, width } = document.querySelector("#ytvp-split").getBoundingClientRect();
        return x + width / 2;""")


def drag(firefox, start, end):
    move = lambda x, ms: {"type": "pointerMove", "x": x, "y": 500, "duration": ms}
    firefox.command("WebDriver:PerformActions", actions=[{
        "type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"},
        "actions": [move(start, 0), {"type": "pointerDown", "button": 0},
                    move((start + end) // 2, 60), move(end, 60), {"type": "pointerUp", "button": 0}],
    }])
    time.sleep(0.3)


def test_compare_shows_the_original_on_the_left(firefox):
    firefox.open("detail-480.webm", 1920, 1080, paused=True)
    firefox.wait_until_drawn()
    enhanced = firefox.screenshot()
    firefox.key("u")
    original = firefox.screenshot()
    firefox.key("u")
    firefox.wait_until_drawn()

    firefox.key("x")
    split = firefox.screenshot()
    assert same(split[LEFT_HALF], original[LEFT_HALF])
    assert same(split[RIGHT_HALF], enhanced[RIGHT_HALF])
    assert not same(original[RIGHT_HALF], enhanced[RIGHT_HALF])


def test_compare_divider_moves(firefox):
    firefox.open("detail-480.webm", 1920, 1080)
    firefox.wait_until_drawn()
    firefox.key("x")
    drag(firefox, 960, 480)
    assert abs(divider(firefox) - 480) <= 2
    hidden = firefox.js("return document.querySelector('#ytvp-canvas').style.clipPath.match(/[\\d.]+%/)[0]")
    assert abs(float(hidden.rstrip("%")) - 25) < 0.2, hidden
    # YouTube must not take it for a click that pauses.
    assert firefox.page("return [youtube.clicks, video.paused]") == [0, False]
    firefox.js("document.querySelector('#ytvp-split').focus()")
    firefox.key(RIGHT)
    assert divider(firefox) > 500

    firefox.key("x")
    assert firefox.js("return document.querySelector('#ytvp-split')") is None
    firefox.key("u")
    firefox.key("x")
    assert firefox.toast().startswith("Nothing to compare")
