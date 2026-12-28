"""The resolution asked of YouTube."""

import time


def test_quality_lock(firefox):
    def chosen():
        return firefox.page("return youtube.chosen")

    def next_video(name, *levels):
        firefox.page(f"""
            Object.assign(youtube, {{ id: "{name}", levels: {list(levels)} }});
            video.src = video.src;
            await new Promise((resolve) => video.addEventListener("playing", resolve, {{ once: true }}));""")

    firefox.open("detail-720.webm")
    firefox.wait_until_drawn()
    assert chosen() == []  # YouTube decides, unless told otherwise

    firefox.set(quality="best")
    assert chosen() == ["hd2160 to hd2160"]
    firefox.page("video.pause(); await video.play();")
    time.sleep(0.3)
    assert len(chosen()) == 1  # only once, so that a choice in YouTube's menu stands

    next_video("second", "hd720", "large", "auto")
    firefox.wait_until_drawn()
    assert chosen()[-1] == "hd720 to hd720"

    next_video("third", "hd2160", "hd1440", "hd1080", "hd720", "large", "auto")
    firefox.set(quality="hd1080")
    assert chosen()[-1] == "hd1080 to hd1080"

    next_video("fourth", "hd2160", "hd1440", "auto")
    firefox.set(quality="hd720")
    assert chosen()[-1] == "hd1440 to hd1440"  # the lowest there is

    firefox.set(quality="auto")
    assert chosen()[-1] == "auto to auto"
