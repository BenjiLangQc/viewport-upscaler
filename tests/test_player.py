"""Where the picture is, and when it is enhanced."""

from firefox import ESCAPE
from helpers import is_shown, options

# 125 % scaling, as on many laptops: positions fall between device pixels.
SCALED = dict(size=(2400, 1360), scale=1.25)


def layout(firefox):
    """Rectangles as x, y, width, height in device pixels."""
    return firefox.js("""
        const box = (element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return [x, y, width, height].map((value) => value * devicePixelRatio);
        };
        const canvas = document.querySelector("#ytvp-canvas");
        return {
          canvas: box(canvas),
          pixels: [canvas.width, canvas.height],
          video: box(document.querySelector("video")),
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


@options(**SCALED)
def test_canvas_covers_the_video(firefox):
    firefox.open("detail-720.webm")
    firefox.wait_until_drawn()
    assert check_alignment(firefox)["pixels"] == [1600, 900]

    firefox.key("v")
    now = check_alignment(firefox)
    assert now["mode"] == "fit" and now["pixels"][0] > 2500, now

    firefox.js("document.querySelector('video').pause()")
    firefox.command("WebDriver:SetWindowRect", width=1801, height=1103)
    firefox.wait_for("document.querySelector('#ytvp-canvas').width < 2500")
    check_alignment(firefox)

    firefox.key(ESCAPE)
    now = check_alignment(firefox)
    assert now["mode"] is None and now["pixels"] == [1600, 900], now


@options(only="webgl", **SCALED)  # would cover the screen with WebGPU
def test_fullscreen(firefox):
    firefox.open("detail-720.webm")
    firefox.set(enabled=True)
    firefox.js("document.querySelector('#movie_player').requestFullscreen()")
    firefox.wait_for("document.fullscreenElement !== null")
    firefox.wait_until_drawn()
    assert check_alignment(firefox)["mode"] is None

    firefox.key("v")  # YouTube's own key here
    firefox.js("document.exitFullscreen()")
    firefox.wait_for("document.fullscreenElement === null")
    firefox.wait_until_drawn()
    assert check_alignment(firefox)["mode"] == "fit"


def test_switching_off_and_on(firefox):
    firefox.open("detail-720.webm", 1920, 1080)
    firefox.wait_until_drawn()
    firefox.key("u")
    assert not is_shown(firefox) and firefox.toast() == "Enhancement off"
    firefox.key("u")
    assert is_shown(firefox) and firefox.toast() == "Upscaled 720p → 1080p with AI"
    firefox.wait_for("!document.querySelector('#ytvp-toast').hasAttribute('data-visible')")


@options(**SCALED)
def test_at_its_own_size_a_video_is_only_cleaned(firefox):
    firefox.open("detail-720.webm")
    firefox.set(enabled=True, size="native")
    assert check_alignment(firefox)["pixels"] == [1280, 720]
    firefox.key("u")
    firefox.key("u")
    assert firefox.toast() == "Cleaned up at 720p"
    firefox.set(autoCleanup=False, cleanup=0)
    assert is_shown(firefox)  # still debanded
    firefox.set(deband=False)
    assert not is_shown(firefox)


def test_next_video(firefox):
    firefox.open("detail-480.webm")
    firefox.wait_until_drawn()
    firefox.js("document.querySelector('video').src = '/clips/detail-360.webm'")
    firefox.wait_for("document.querySelector('video').videoHeight === 360")
    firefox.wait_until_drawn()
    check_alignment(firefox)
    assert "3.56×" not in firefox.info()["detail"] and "2.00×" in firefox.info()["detail"]
    assert firefox.js("return document.querySelectorAll('#ytvp-canvas, #ytvp-button').length") == 2
