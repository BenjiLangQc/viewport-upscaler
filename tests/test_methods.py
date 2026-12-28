"""FSR and the neural networks, as chosen in the popup or with N."""

from itertools import combinations

from helpers import difference, options, same

QUALITIES = ["low", "medium", "high", "ultra"]


def test_every_quality_draws_its_own_picture(firefox):
    firefox.open("detail-480.webm", 1920, 1080, paused=True)
    firefox.set(upscale=False)
    pictures = {"off": firefox.screenshot()}
    firefox.set(upscale=True)
    for quality in QUALITIES:
        firefox.set(aiQuality=quality)
        pictures[quality] = firefox.screenshot()
    firefox.set(method="fsr")
    pictures["fsr"] = firefox.screenshot()
    for a, b in combinations(pictures, 2):
        assert difference(pictures[a], pictures[b]) > 3, f"{a} looks like {b}"

    firefox.set(method="ai")
    assert same(firefox.screenshot(), pictures["ultra"])
    for quality in ("high", "ultra", "low", "medium"):  # without waiting in between
        with firefox.popup():
            firefox.js("""
                const input = document.getElementById("aiQuality");
                input.value = arguments[0];
                input.dispatchEvent(new Event("change"));""", quality)
    firefox.wait_until_drawn()
    assert same(firefox.screenshot(), pictures["medium"])


def test_n_switches_between_ai_and_fsr(firefox):
    firefox.open("detail-720.webm", 1920, 1080, paused=True)
    firefox.set(aiQuality="high")
    ai = firefox.screenshot()
    firefox.key("n")
    assert firefox.toast() == "Upscaling with FSR"
    firefox.wait_until_drawn()
    assert not same(firefox.screenshot(), ai)
    firefox.key("n")
    assert firefox.toast() == "Upscaling with AI, high quality"
    firefox.wait_until_drawn()
    assert same(firefox.screenshot(), ai)


@options(bare=True)
def test_frame_is_the_right_one_when_paused(firefox):
    firefox.open("count-60.webm", 2560, 1440, path="bare")
    wrong = firefox.page("""
        const wrong = [];
        const check = async (what) => {
          await wait(400);
          await Promise.all(frames.map((frame) => frame.read));
          const [shown, wanted] = [frames.at(-1)?.number, numberInVideo()];
          if (shown !== wanted) wrong.push(`${what}: ${shown} instead of ${wanted}`);
          frames.length = 0;
        };
        let frames;
        for (const method of ["s", "fsr"]) {
          await video.play();
          await start(method, {}, !!navigator.gpu);
          frames = watchFrames();
          for (let i = 0; i < 6; i++) {
            await video.play();
            await wait(200 + i * 23);
            video.pause();
            await check("paused");
          }
          for (const time of [1.5, 9, 3.2, 7.7]) {
            video.currentTime = time;
            await check("moved while paused");
          }
        }
        return wrong;""")
    assert not wrong, wrong
