"use strict";

// Helpers for tests that use upscaler.js directly on the page, without the
// extension around it.

const USUAL = { sharpness: 0.5, strength: 0.45, cleanup: 0.25, deband: true };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let upscaler = null;

// Lets tests read textures back.
if (window.GPUDevice) {
  const { createTexture } = GPUDevice.prototype;
  GPUDevice.prototype.createTexture = function (options) {
    return createTexture.call(this, { ...options, usage: options.usage | GPUTextureUsage.COPY_SRC });
  };
}

// Starts afresh and waits until the method is at work.
async function start(method, settings = {}, webgpu = true) {
  upscaler?.dispose();
  upscaler = new Upscaler(video);
  if (!webgpu) upscaler.gpuStatus = "failed";
  await change(method, settings);
}

async function change(method, settings = {}) {
  upscaler.configure(true, { ...USUAL, ...settings, method });
  await until(() => {
    const { status, usesAi, output } = upscaler;
    return status === "active" && (method === "fsr" || usesAi || output[0] === video.videoWidth);
  });
}

async function until(isDone) {
  for (const end = performance.now() + 15000; performance.now() < end; await wait(10)) {
    if (isDone()) return;
  }
  throw new Error(`Waited too long: ${upscaler.status}, WebGPU ${upscaler.gpuStatus}`);
}

// The picture on the canvas. It can only be read right after drawing.
function pixels() {
  upscaler.render();
  const { width, height } = upscaler.canvas;
  const copy = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
  copy.drawImage(upscaler.canvas, 0, 0);
  return copy.getImageData(0, 0, width, height).data;
}

function compare(a, b) {
  let sum = 0;
  let far = 0;
  for (let i = 0; i < a.length; i++) {
    const difference = Math.abs(a[i] - b[i]);
    sum += difference;
    if (difference > 8) far++;
  }
  const count = (a.length * 3) / 4; // without alpha, which is always equal
  return { sameSize: a.length === b.length, mean: sum / count, far: far / count };
}

/* The "count" clips show each frame's number as ten bright or dark blocks along
   the top, the lowest bit first. */

const toNumber = (isBright) =>
  Array.from({ length: 10 }, (_, bit) => (isBright((bit + 0.5) / 10) ? 1 << bit : 0)).reduce((a, b) => a + b);

function numberInVideo() {
  const context = new OffscreenCanvas(10, 1).getContext("2d", { willReadFrequently: true });
  context.drawImage(video, 0, 0, video.videoWidth, 60, 0, 0, 10, 1);
  const { data } = context.getImageData(0, 0, 10, 1);
  return toNumber((x) => data[Math.floor(x * 10) * 4] > 127);
}

// Notes the number and time of every frame drawn from now on.
function watchFrames() {
  const frames = [];
  const { gpu } = upscaler;
  const painter = gpu ?? upscaler;
  const { draw } = painter;
  painter.draw = function (...args) {
    const result = draw.apply(this, args);
    const frame = { time: performance.now() };
    frames.push(frame);
    frame.read = gpu ? readGpu(gpu, frame) : readGl(upscaler.gl, frame);
    return result;
  };
  return frames;
}

function readGl(gl, frame) {
  const { width, height } = gl.canvas;
  const row = new Uint8Array(width * 4);
  gl.readPixels(0, Math.round(height * 0.97), width, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
  frame.number = toNumber((x) => row[Math.floor(x * width) * 4] > 127);
}

// Without waiting for the GPU, which would disturb the playback.
async function readGpu({ device, canvas: { width, height }, fitted, network }, frame) {
  const texture = [fitted, network?.output].find((t) => t?.width === width && t.height === height);
  const bytesPerRow = Math.ceil((width * 8) / 256) * 256;
  const buffer = device.createBuffer({
    size: bytesPerRow,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const encoder = device.createCommandEncoder();
  const origin = [0, Math.round(height * 0.03), 0];
  encoder.copyTextureToBuffer({ texture, origin }, { buffer, bytesPerRow }, [width, 1]);
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const row = new Float16Array(buffer.getMappedRange());
  frame.number = toNumber((x) => row[Math.floor(x * width) * 4] > 0.5);
  buffer.destroy();
}
