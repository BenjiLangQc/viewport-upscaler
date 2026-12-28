"""Where the picture is, and when it is enhanced."""

from firefox import ESCAPE
from helpers import SCALED, check_alignment, is_shown, options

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
