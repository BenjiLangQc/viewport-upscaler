"""The WebGPU version, against the WebGL one."""

from helpers import options

SHARP = "{ strength: 1, cleanup: 0, deband: false }"


def compare(firefox, clip, width, height, methods, settings):
    """The pictures aren't identical: Firefox converts the video's colours differently."""
    firefox.open(clip, width, height, path="bare", paused=True)
    results = firefox.page(f"""
        const methods = {methods};
        const pictures = {{}};
        for (const webgpu of [true, false]) {{
          for (const method of methods) {{
            await start(method, {settings}, webgpu);
            if (webgpu !== (upscaler.gpu !== null)) throw new Error("WebGPU isn't available");
            (pictures[method] ??= []).push(pixels());
          }}
        }}
        return methods.map((method) => ({{ method, ...compare(...pictures[method]) }}));""")
    for result in results:
        assert result["sameSize"] and result["mean"] < 0.8 and result["far"] < 0.005, (clip, width, result)


@options(only="webgpu", bare=True)
def test_same_picture_as_webgl(firefox):
    everything = '["fsr", "xs", "s", "m", "l"]'
    compare(firefox, "detail-720.webm", 1920, 1080, everything, SHARP)  # shrunk after the network
    compare(firefox, "detail-480.webm", 2560, 1440, everything, SHARP)  # enlarged further
    compare(firefox, "detail-720.webm", 2560, 1440, '["fsr", "m"]', "{}")
    compare(firefox, "detail-720.webm", 1280, 720, '["fsr"]', "{}")  # only cleaned


@options(only="webgpu", bare=True)
def test_same_colours_for_other_video_formats(firefox):
    for clip in ("detail-h264.mp4", "detail-av1.webm"):
        compare(firefox, clip, 2560, 1440, '["fsr", "s"]', "{}")


@options(only="webgpu", bare=True)
def test_recovers_from_a_driver_restart(firefox):
    firefox.open("detail-720.webm", 1920, 1080, path="bare")
    state = """[upscaler.gpu ? "WebGPU" : "WebGL", upscaler.status, upscaler.usesAi,
                document.querySelectorAll("#ytvp-canvas").length]"""
    # Lost right after starting, it probably doesn't work here at all.
    assert firefox.page(f"""
        await start("s");
        upscaler.gpu.device.destroy();
        await until(() => upscaler.gpuStatus === "failed" && upscaler.status === "active" && upscaler.usesAi);
        return {state};""") == ["WebGL", "active", True, 1]
    # Lost later, it is started again.
    assert firefox.page(f"""
        await start("s");
        const {{ gpu }} = upscaler;
        const now = performance.now.bind(performance);
        performance.now = () => now() + 20000;
        gpu.device.destroy();
        await wait(200);
        performance.now = now;
        await until(() => upscaler.gpu && upscaler.gpu !== gpu && upscaler.status === "active");
        return {state};""") == ["WebGPU", "active", True, 1]
    assert firefox.page("upscaler.dispose(); return document.querySelectorAll('#ytvp-canvas').length") == 0
