"""What is different on Twitch."""

import time

from helpers import SCALED, check_alignment, is_shown, options


def open_channel(firefox, clip="detail-720.webm", width=1600, **query):
    firefox.open(clip, width, path="channel", **query)
    firefox.wait_until_drawn()


@options(**SCALED)
def test_twitch_enhances_and_fills_the_window(firefox):
    open_channel(firefox, width=1500)
    before = check_alignment(firefox)
    assert before["mode"] is None and before["pixels"][0] > 1280, before

    firefox.key("v")
    now = check_alignment(firefox)
    window = now["window"]
    scale = min(window[0] / 1280, window[1] / 720)
    assert now["mode"] == "fit" and abs(now["pixels"][0] - 1280 * scale) <= 1, now
    top, height = now["canvas"][1], now["canvas"][3]
    assert abs(top + height / 2 - window[1] / 2) <= 1, (now, "not in the middle")
    covered = firefox.js("""
        const player = document.querySelector(".video-player");
        return [[5, 5], [innerWidth - 5, 5], [5, innerHeight - 5], [innerWidth - 5, innerHeight - 5]]
          .every(([x, y]) => player.contains(document.elementFromPoint(x, y)));""")
    assert covered, "the menu or the chat is in front of the video"

    firefox.key("v")
    assert check_alignment(firefox)["pixels"] == before["pixels"]


def test_twitch_player_in_the_corner(firefox):
    open_channel(firefox)
    firefox.key("v")
    firefox.page("goTo('/directory')")
    firefox.wait_for("!document.documentElement.hasAttribute('data-ytvp')", 3)
    firefox.wait_until_drawn()
    assert not is_shown(firefox)  # smaller than the video itself
    firefox.key("u")
    assert firefox.toast() is None  # the keys belong to the page now

    firefox.page("goTo('/channel')")
    firefox.wait_for("document.documentElement.hasAttribute('data-ytvp')", 3)
    firefox.wait_until_drawn()
    check_alignment(firefox)


def test_twitch_keys_do_nothing_while_typing_in_chat(firefox):
    open_channel(firefox)
    firefox.js("document.querySelector('.chat-input').focus()")
    for key in "uvnxb":
        firefox.key(key)
    assert is_shown(firefox) and firefox.toast() is None
    assert firefox.js("return document.querySelector('.chat-input').textContent") == "uvnxb"


def test_twitch_button_returns_when_the_controls_are_rebuilt(firefox):
    open_channel(firefox)
    in_controls = "document.querySelector('.player-controls__right-control-group > #ytvp-button') !== null"
    firefox.wait_for(in_controls)
    firefox.page("buildControls()")
    firefox.wait_for(in_controls, 3)
    firefox.js("document.querySelector('#ytvp-button').click()")
    assert check_alignment(firefox)["mode"] == "fit"


def test_twitch_quality_lock(firefox):
    def chosen():
        return firefox.page("return twitch.chosen")

    open_channel(firefox)
    assert chosen() == []
    firefox.set(quality="best")
    assert chosen() == ["1080p60"]
    firefox.set(quality="hd720")
    assert chosen()[-1] == "720p60"  # rather than 720p30
    firefox.page("goTo('/other')")
    time.sleep(1.5)
    assert chosen()[-1] == "720p60" and len(chosen()) == 3  # again for the next channel
    firefox.set(quality="auto")
    assert chosen()[-1] == "automatic: true"


def test_twitch_clips_from_another_server(firefox):
    open_channel(firefox, server="readable")
    check_alignment(firefox)
    assert "with AI" in firefox.info()["detail"]

    firefox.open("detail-720.webm", 1600, path="channel", server="private")
    time.sleep(1.5)
    assert not is_shown(firefox)
    assert firefox.info()["detail"] == "This video's server doesn't let it be enhanced."
    start = firefox.js("return document.querySelector('video').currentTime")
    time.sleep(0.4)
    assert firefox.js("return document.querySelector('video').currentTime") != start, "it stopped playing"
