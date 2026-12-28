"""
Measures speed: time per frame, playback at 60 fps, and stalls at the start.

    python tests/speed.py

Takes about a minute and a half, in a window that should stay visible. Nothing
else should be using the graphics card meanwhile.
"""

import sys

import clips
from firefox import Firefox

METHODS = {"fsr": "FSR", "xs": "Low", "s": "Medium", "m": "High", "l": "Ultra"}
SCREEN = (3840, 2160)

# By the GPU's own clock: Firefox notices finished work only every 100 ms.
GPU_TIME = """
  const { device } = upscaler.gpu;
  const { QUERY_RESOLVE, COPY_SRC, COPY_DST, MAP_READ } = GPUBufferUsage;
  const querySet = device.createQuerySet({ type: "timestamp", count: 8 });
  const resolved = device.createBuffer({ size: 64, usage: QUERY_RESOLVE | COPY_SRC });
  const readable = device.createBuffer({ size: 64, usage: COPY_DST | MAP_READ });
  const create = device.createCommandEncoder.bind(device);
  let last;
  const createTimed = () => {
    const encoder = create();
    const { beginComputePass, beginRenderPass, finish } = encoder;
    last = 0;
    encoder.beginComputePass = () => beginComputePass.call(encoder,
      last++ ? {} : { timestampWrites: { querySet, beginningOfPassWriteIndex: 0 } });
    let render = 0;
    encoder.beginRenderPass = (options) => beginRenderPass.call(encoder,
      { ...options, timestampWrites: { querySet, endOfPassWriteIndex: ++render } });
    encoder.finish = () => {
      last = render;
      encoder.resolveQuerySet(querySet, 0, 8, resolved, 0);
      encoder.copyBufferToBuffer(resolved, 0, readable, 0, 64);
      return finish.call(encoder);
    };
    return encoder;
  };
  const times = [];
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 30; j++) upscaler.render();
    device.createCommandEncoder = createTimed;
    upscaler.render();
    device.createCommandEncoder = create;
    await readable.mapAsync(GPUMapMode.READ);
    const stamps = new BigUint64Array(readable.getMappedRange().slice());
    readable.unmap();
    times.push(Number(stamps[last] - stamps[0]) / 1e6);
  }
  return times.sort((a, b) => a - b)[2];"""

GL_TIME = """
  const { gl } = upscaler;
  const finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  const times = [];
  for (let i = 0; i < 3; i++) {
    finish();
    const start = performance.now();
    for (let j = 0; j < 30; j++) upscaler.render();
    finish();
    times.push((performance.now() - start) / 30);
  }
  return times.sort((a, b) => a - b)[1];"""

PLAYBACK = """
  const frames = watchFrames();
  let refreshes = 0;
  let longest = 0;
  let before = performance.now();
  let isRunning = true;
  requestAnimationFrame(function count(now) {
    refreshes++;
    longest = Math.max(longest, now - before);
    before = now;
    if (isRunning) requestAnimationFrame(count);
  });
  await wait(800);
  frames.length = refreshes = longest = 0;
  const start = performance.now();
  await wait(2500);
  const seconds = (performance.now() - start) / 1000;
  isRunning = false;
  const drawn = frames.splice(0);
  await Promise.all(drawn.map((frame) => frame.read));
  const numbers = drawn.map((frame) => frame.number).filter((number, i, all) => number !== all[i - 1]);
  const skipped = numbers.slice(1).reduce((sum, number, i) => sum + Math.max(0, number - numbers[i] - 1), 0);
  return { drawn: drawn.length / seconds, skipped, refreshes: refreshes / seconds, longest };"""

START = """
  let longest = 0;
  let before = performance.now();
  let isRunning = true;
  requestAnimationFrame(function watch(now) {
    longest = Math.max(longest, now - before);
    before = now;
    if (isRunning) requestAnimationFrame(watch);
  });
  await wait(300);
  longest = 0;
  const begin = performance.now();
  await start(METHOD);
  const ready = performance.now() - begin;
  await wait(500);
  isRunning = false;
  return { ready, longest };"""

ALLOW_TIMING = """
  const { requestDevice } = GPUAdapter.prototype;
  GPUAdapter.prototype.requestDevice = function (options) {
    return requestDevice.call(this,
      { ...options, requiredFeatures: [...options.requiredFeatures, "timestamp-query"] });
  };"""


def main():
    clips.make_all()
    with Firefox(webgpu=True, bare=True, size=(1500, 900), visible=True) as firefox:
        def open_clip(clip, **options):
            ratio = firefox.js("return devicePixelRatio")
            firefox.open(clip, SCREEN[0] / ratio, SCREEN[1] / ratio, path="bare", **options)

        for lines in (1080, 1440):
            open_clip(f"motion-{lines}.webm", paused=True)
            firefox.page(ALLOW_TIMING)
            print(f"\nTime per frame, {lines}p to {SCREEN[1]}p     WebGL     WebGPU")
            for method, name in METHODS.items():
                times = []
                for webgpu, measure in ((False, GL_TIME), (True, GPU_TIME)):
                    firefox.page(f"await start('{method}', {{}}, {str(webgpu).lower()})")
                    times.append(firefox.page(measure))
                print(f"  {name:32}{times[0]:7.2f} ms {times[1]:7.2f} ms", flush=True)

        print("\nPlaying 60 fps to 2160p   drawn   skipped   page refreshes   longest gap")
        for clip in ("count-60.webm", "motion-1440.webm"):
            for method, name in METHODS.items():
                open_clip(clip)
                firefox.page(f"await start('{method}')")
                result = firefox.page(PLAYBACK)
                # Only the "count" clips have numbered frames.
                skipped = result["skipped"] if clip.startswith("count") else "-"
                label = f"{name}, {'1080p' if clip.startswith('count') else '1440p'}"
                print(f"  {label:22}{result['drawn']:5.0f}/s {skipped:>7} {result['refreshes']:14.0f}/s"
                      f" {result['longest']:10.0f} ms", flush=True)

        print("\nStarting while a video plays   ready after   longest gap")
        for method, name in METHODS.items():
            open_clip("motion-1080.webm")
            result = firefox.page(START.replace("METHOD", repr(method)))
            print(f"  {name:28}{result['ready']:9.0f} ms {result['longest']:10.0f} ms", flush=True)


if __name__ == "__main__":
    sys.exit(main())
