"use strict";

/*
 * Draws a video, cleaned of compression artifacts and upscaled on the GPU, into
 * a canvas laid exactly over it. The work is done in WebGPU by gpu.js; the WebGL
 * shaders here and in ai.js do the same where WebGPU isn't available.
 *
 * The EASU and RCAS shaders are a GLSL port of the EASU (edge-adaptive upscaling) and
 * RCAS (sharpening) passes of AMD FidelityFX Super Resolution 1.0:
 *
 * Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

const VERTEX_SHADER = `#version 300 es
void main() {
  // One triangle that covers the whole target.
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const CLEAN_SHADER = `#version 300 es
precision highp float;
uniform sampler2D source;
uniform float strength; // of the smoothing: 0 = none, 1 = strongest
uniform bool deband;
out vec4 color;

vec3 load(ivec2 p) {
  return texelFetch(source, clamp(p, ivec2(0), textureSize(source, 0) - 1), 0).rgb;
}

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

float random(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 c = load(p);

  // Fuzz around edges and block noise: average with nearby texels of almost
  // the same colour, which leaves real edges alone. Colour is averaged more
  // freely than brightness: compression damages it most, and the eye sees
  // little detail in it.
  if (strength > 0.0) {
    float range = 0.06 * strength;
    float ownLuma = luma(c);
    vec2 lumaSum = vec2(ownLuma, 1.0);
    vec4 chromaSum = vec4(c - ownLuma, 1.0);
    for (int y = -2; y <= 2; y++) {
      for (int x = -2; x <= 2; x++) {
        if (x == 0 && y == 0) continue;
        vec3 s = load(p + ivec2(x, y));
        vec3 d = (s - c) / range;
        float distance2 = float(x * x + y * y) / 4.5;
        float l = luma(s);
        lumaSum += vec2(l, 1.0) * exp(-0.5 * dot(d, d) - distance2);
        chromaSum += vec4(s - l, 1.0) * exp(-0.5 * dot(d, d) / 9.0 - distance2);
      }
    }
    c = lumaSum.x / lumaSum.y + chromaSum.rgb / chromaSum.a;
  }

  // Banding: where four texels further away differ by no more than a band
  // step, this is a smooth gradient, so use their average. The limit is fixed
  // because the size of a step comes from 8-bit video, where one step of colour
  // moves red or blue by about 2 levels. Above 4, faint real texture suffers.
  if (deband) {
    float angle = 6.2832 * random(gl_FragCoord.xy);
    float radius = 4.0 + 12.0 * random(gl_FragCoord.yx + 0.5);
    ivec2 o = ivec2(round(vec2(cos(angle), sin(angle)) * radius));
    vec3 n = load(p + o), s = load(p - o);
    vec3 e = load(p + ivec2(-o.y, o.x)), w = load(p + ivec2(o.y, -o.x));
    vec3 difference = max(max(abs(n - c), abs(s - c)), max(abs(e - c), abs(w - c)));
    if (all(lessThan(difference, vec3(3.0 / 255.0)))) c = 0.25 * (n + s + e + w);
  }

  color = vec4(c, 1.0);
}`;

const EASU_SHADER = `#version 300 es
precision highp float;
uniform sampler2D source;
uniform vec2 size; // of the output
out vec4 color;

vec3 load(ivec2 p) {
  return texelFetch(source, clamp(p, ivec2(0), textureSize(source, 0) - 1), 0).rgb;
}

float luma(vec3 c) {
  return c.g + 0.5 * (c.r + c.b);
}

// Accumulates edge direction and strength around one of the four nearest texels.
void analyse(inout vec2 dir, inout float len, float w,
             float up, float left, float mid, float right, float down) {
  float range = max(abs(right - mid), abs(mid - left));
  float d = right - left;
  float l = range > 0.0 ? clamp(abs(d) / range, 0.0, 1.0) : 0.0;
  dir.x += d * w;
  len += l * l * w;

  range = max(abs(down - mid), abs(mid - up));
  d = down - up;
  l = range > 0.0 ? clamp(abs(d) / range, 0.0, 1.0) : 0.0;
  dir.y += d * w;
  len += l * l * w;
}

// Adds one texel, weighted by a Lanczos-like kernel rotated along the edge.
void tap(inout vec4 sum, vec2 offset, vec2 dir, vec2 len, float lobe, float limit, vec3 c) {
  vec2 v = vec2(dot(offset, dir), dot(offset, vec2(-dir.y, dir.x))) * len;
  float d2 = min(dot(v, v), limit);
  float base = 0.4 * d2 - 1.0;
  float window = lobe * d2 - 1.0;
  base = 25.0 / 16.0 * base * base - 9.0 / 16.0;
  float w = base * window * window;
  sum += vec4(c * w, w);
}

void main() {
  // The texture has the stored frame's own size, which is not videoWidth x
  // videoHeight when the video has non-square pixels.
  vec2 pos = gl_FragCoord.xy * vec2(textureSize(source, 0)) / size - 0.5;
  ivec2 p = ivec2(floor(pos));
  vec2 f = pos - floor(pos);

  //     b c
  //   e f g h
  //   i j k l
  //     n o
  vec3 b = load(p + ivec2(0, -1)), c = load(p + ivec2(1, -1));
  vec3 e = load(p + ivec2(-1, 0)), ff = load(p), g = load(p + ivec2(1, 0)), h = load(p + ivec2(2, 0));
  vec3 i = load(p + ivec2(-1, 1)), j = load(p + ivec2(0, 1)), k = load(p + ivec2(1, 1)), l = load(p + ivec2(2, 1));
  vec3 n = load(p + ivec2(0, 2)), o = load(p + ivec2(1, 2));

  float bL = luma(b), cL = luma(c), eL = luma(e), fL = luma(ff), gL = luma(g), hL = luma(h);
  float iL = luma(i), jL = luma(j), kL = luma(k), lL = luma(l), nL = luma(n), oL = luma(o);

  vec2 dir = vec2(0.0);
  float len = 0.0;
  analyse(dir, len, (1.0 - f.x) * (1.0 - f.y), bL, eL, fL, gL, jL);
  analyse(dir, len, f.x * (1.0 - f.y), cL, fL, gL, hL, kL);
  analyse(dir, len, (1.0 - f.x) * f.y, fL, iL, jL, kL, nL);
  analyse(dir, len, f.x * f.y, gL, jL, kL, lL, oL);

  float dirLength2 = dot(dir, dir);
  dir = dirLength2 < 1.0 / 32768.0 ? vec2(1.0, 0.0) : dir * inversesqrt(dirLength2);
  len = 0.5 * len;
  len *= len;

  float stretch = 1.0 / max(abs(dir.x), abs(dir.y));
  vec2 len2 = vec2(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);
  float lobe = 0.5 + (0.21 - 0.5) * len;
  float limit = 1.0 / lobe;

  vec4 sum = vec4(0.0);
  tap(sum, vec2(0.0, -1.0) - f, dir, len2, lobe, limit, b);
  tap(sum, vec2(1.0, -1.0) - f, dir, len2, lobe, limit, c);
  tap(sum, vec2(-1.0, 0.0) - f, dir, len2, lobe, limit, e);
  tap(sum, vec2(0.0, 0.0) - f, dir, len2, lobe, limit, ff);
  tap(sum, vec2(1.0, 0.0) - f, dir, len2, lobe, limit, g);
  tap(sum, vec2(2.0, 0.0) - f, dir, len2, lobe, limit, h);
  tap(sum, vec2(-1.0, 1.0) - f, dir, len2, lobe, limit, i);
  tap(sum, vec2(0.0, 1.0) - f, dir, len2, lobe, limit, j);
  tap(sum, vec2(1.0, 1.0) - f, dir, len2, lobe, limit, k);
  tap(sum, vec2(2.0, 1.0) - f, dir, len2, lobe, limit, l);
  tap(sum, vec2(0.0, 2.0) - f, dir, len2, lobe, limit, n);
  tap(sum, vec2(1.0, 2.0) - f, dir, len2, lobe, limit, o);

  // Clamping to the four nearest texels removes ringing.
  vec3 lo = min(min(ff, g), min(j, k));
  vec3 hi = max(max(ff, g), max(j, k));
  color = vec4(clamp(sum.rgb / sum.a, lo, hi), 1.0);
}`;

const RCAS_SHADER = `#version 300 es
precision highp float;
uniform sampler2D source;
uniform float sharpness; // 0 = none, 1 = strongest
out vec4 color;

vec3 load(ivec2 p) {
  return texelFetch(source, clamp(p, ivec2(0), textureSize(source, 0) - 1), 0).rgb;
}

float luma(vec3 c) {
  return c.g + 0.5 * (c.r + c.b);
}

void main() {
  // The canvas is bottom-up, the video top-down.
  ivec2 p = ivec2(gl_FragCoord.xy);
  p.y = textureSize(source, 0).y - 1 - p.y;

  vec3 b = load(p + ivec2(0, -1)), d = load(p + ivec2(-1, 0)), e = load(p);
  vec3 f = load(p + ivec2(1, 0)), h = load(p + ivec2(0, 1));

  // Isolated noise is sharpened less than real detail.
  float bL = luma(b), dL = luma(d), eL = luma(e), fL = luma(f), hL = luma(h);
  float range = max(max(max(bL, dL), max(fL, hL)), eL) - min(min(min(bL, dL), min(fL, hL)), eL);
  float noise = range > 0.0 ? clamp(abs(0.25 * (bL + dL + fL + hL) - eL) / range, 0.0, 1.0) : 0.0;

  // The strongest sharpening that keeps every channel within 0..1.
  vec3 lo = min(min(b, d), min(f, h));
  vec3 hi = max(max(b, d), max(f, h));
  vec3 hitMin = lo / max(4.0 * hi, 1e-5);
  vec3 hitMax = (1.0 - hi) / min(4.0 * lo - 4.0, -1e-5);
  vec3 limits = max(-hitMin, hitMax);
  float lobe = clamp(max(limits.r, max(limits.g, limits.b)), -0.1875, 0.0);
  lobe *= sharpness * (1.0 - 0.5 * noise);

  vec3 result = (lobe * (b + d + f + h) + e) / (4.0 * lobe + 1.0);

  // The passes before this one keep 10 bits per channel. Dithering down to 8
  // stops smooth gradients from turning back into bands.
  float dither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  color = vec4(result + dither / 255.0, 1.0);
}`;

function createTexture(gl) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

function createProgram(gl, fragmentSource) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX_SHADER],
    [gl.FRAGMENT_SHADER, fragmentSource],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const logs = gl.getAttachedShaders(program).map((s) => gl.getShaderInfoLog(s));
    throw new Error(`Shader failed: ${logs.join("\n")}`);
  }
  return program;
}

// For the neural networks, which always double the size: shrinks their picture
// to the wanted size, averaging four smooth samples per pixel.
const SHRINK_TO_FIT_SHADER = `#version 300 es
precision highp float;
uniform sampler2D source;
uniform vec2 size; // of the output
out vec4 color;

void main() {
  vec4 sum = vec4(0.0);
  for (int i = 0; i < 4; i++) {
    vec2 o = vec2(i & 1, i >> 1) * 0.5 - 0.25;
    sum += texture(source, (gl_FragCoord.xy + o) / size);
  }
  color = sum / 4.0;
}`;

class Upscaler {
  constructor(video) {
    this.video = video;
    this.enabled = false;
    this.sharpness = 0; // of FSR
    this.strength = 0; // of the neural networks
    this.cleanup = 0;
    this.deband = false;
    this.method = "fsr"; // or one of the neural networks: "xs", "s", "m", "l"
    this.network = null;
    this.gpu = null; // see gpu.js
    this.gpuStatus = "unused"; // or "starting", "ready", "failed"
    this.usesAi = false;
    // Where a comparison is split, from 0 (all enhanced) to 1 (all original).
    this.split = 0;
    this.onUpdate = () => {};
    this.gl = null;
    // "off" | "waiting" | "idle" | "active" | "protected" | "unreadable" | "unsupported"
    this.status = "off";
    this.output = null;
    this.videoFrameRequest = 0;
    this.animationRequest = 0;
    this.lastFrame = null;
    this.lastRefresh = 0;
    this.refreshGap = 16; // ms between the screen's refreshes
    this.wasNew = false;
    this.pausedSince = null;

    // The canvas on the page: this one for WebGL, or that of gpu.js.
    this.canvas = this.ownCanvas = document.createElement("canvas");
    this.canvas.id = "ytvp-canvas";
    this.canvas.style.display = "none";
    video.after(this.canvas);

    this.onVideoFrame = this.onVideoFrame.bind(this);
    this.onAnimationFrame = this.onAnimationFrame.bind(this);
    this.onEmptied = () => this.hide("waiting");
    // Covers size changes while paused, when no new frames arrive.
    this.resizeObserver = new ResizeObserver(() => this.render());
    this.resizeObserver.observe(video);
    video.addEventListener("emptied", this.onEmptied);
    this.ownCanvas.addEventListener("webglcontextlost", () => {
      this.gl = null;
      if (this.canvas === this.ownCanvas) this.hide("waiting");
    });
  }

  configure(enabled, { sharpness, strength, cleanup, deband, method = "fsr" }) {
    this.sharpness = sharpness;
    this.strength = strength;
    this.cleanup = cleanup;
    this.deband = deband;
    this.method = method;
    this.enabled = enabled;
    if (enabled) {
      if (this.status === "off") this.status = "waiting";
      this.prepareGpu(); // so that it's ready when the video is
      this.render();
      this.watch();
    } else {
      this.hide("off");
    }
  }

  get cleans() {
    return this.cleanup > 0 || this.deband;
  }

  dispose() {
    this.enabled = false;
    this.isDisposed = true;
    if (this.videoFrameRequest) this.video.cancelVideoFrameCallback(this.videoFrameRequest);
    cancelAnimationFrame(this.animationRequest);
    this.resizeObserver.disconnect();
    this.video.removeEventListener("emptied", this.onEmptied);
    this.gl?.getExtension("WEBGL_lose_context")?.loseContext();
    this.gpu?.dispose();
    this.gpu = null;
    this.canvas.remove();
  }

  // Firefox reports video frames only about 25 times a second, whatever the
  // frame rate. That is enough to notice playback starting, or a seek while
  // paused; onAnimationFrame then catches every frame during playback.
  watch() {
    this.videoFrameRequest ||= this.video.requestVideoFrameCallback(this.onVideoFrame);
  }

  onVideoFrame() {
    this.videoFrameRequest = 0;
    if (!this.enabled) return;
    if (!this.animationRequest) {
      this.render();
      this.pausedSince = null;
      this.animationRequest = requestAnimationFrame(this.onAnimationFrame);
    }
    this.watch();
  }

  onAnimationFrame(now) {
    this.animationRequest = 0;
    if (!this.enabled || this.status !== "active") return;
    // One more frame can still be shown just after pausing.
    this.pausedSince = this.video.paused ? (this.pausedSince ?? now) : null;
    if (this.pausedSince !== null && now - this.pausedSince > 200) {
      this.render();
      return;
    }
    // Without Firefox's painted-frame counter, redraw at up to 120 fps.
    const frame = this.video.mozPaintedFrames ?? Math.floor(now / 8.3);
    const isNew = frame !== this.lastFrame;
    // The counter runs one screen refresh behind. On a slow screen, a 60 fps
    // frame can come and go in that time, so look once more after each. The
    // shortest recent gap tells: a busy GPU makes gaps longer on any screen, and
    // drawing twice would only make it busier.
    this.refreshGap = Math.min(now - this.lastRefresh, this.refreshGap * 1.02);
    const isSlow = this.refreshGap > 8;
    if (isNew || (isSlow && this.wasNew)) this.render();
    this.lastFrame = frame;
    this.lastRefresh = now;
    this.wasNew = isNew;
    this.animationRequest = requestAnimationFrame(this.onAnimationFrame);
  }

  hide(status) {
    this.status = status;
    this.output = null;
    this.canvas.style.display = "none";
    this.onUpdate();
  }

  // The area the picture covers, in whole device pixels, so that the browser
  // never rescales the canvas.
  measure() {
    const { videoWidth, videoHeight } = this.video;
    const box = this.video.getBoundingClientRect();
    const dpr = devicePixelRatio;
    const fit = Math.min(box.width / videoWidth, box.height / videoHeight) * dpr;
    const width = Math.round(videoWidth * fit);
    const height = Math.round(videoHeight * fit);
    return {
      width,
      height,
      left: Math.round((box.left + box.width / 2) * dpr - width / 2),
      top: Math.round((box.top + box.height / 2) * dpr - height / 2),
    };
  }

  place(area) {
    const { canvas } = this;
    const dpr = devicePixelRatio;
    canvas.style.display = "block";
    const parent = (canvas.offsetParent ?? canvas.parentElement).getBoundingClientRect();
    if (canvas.width !== area.width) canvas.width = area.width;
    if (canvas.height !== area.height) canvas.height = area.height;
    canvas.style.width = `${area.width / dpr}px`;
    canvas.style.height = `${area.height / dpr}px`;
    canvas.style.left = `${area.left / dpr - parent.left}px`;
    canvas.style.top = `${area.top / dpr - parent.top}px`;
    canvas.style.clipPath = this.split ? `inset(0 0 0 ${this.split * 100}%)` : "";
  }

  render() {
    const { video } = this;
    if (!this.enabled || !video.videoWidth || video.readyState < video.HAVE_CURRENT_DATA) return;
    if (video.mediaKeys) return this.hide("protected");

    const area = this.measure();
    // At exactly its own size a video can still be cleaned up.
    const spare = Math.min(area.width - video.videoWidth, area.height - video.videoHeight);
    if (spare < 0 || (spare === 0 && !this.cleans)) return this.hide("idle");
    if (!this.prepareGpu()) return this.hide("waiting");
    const { gpu } = this;
    if (!gpu && !this.gl && !this.initialise()) return this.hide("unsupported");

    this.show(gpu ? gpu.canvas : this.ownCanvas);
    this.place(area);
    try {
      if (gpu) this.usesAi = gpu.draw(video, this.storedSize(), this);
      else this.draw(area.width, area.height);
    } catch (error) {
      if (error.name !== "SecurityError") throw error;
      return this.hide("unreadable"); // from another server
    }
    this.status = "active";
    this.output = [area.width, area.height];
    this.onUpdate();
  }

  show(canvas) {
    if (this.canvas === canvas) return;
    canvas.id = this.canvas.id;
    this.canvas.replaceWith(canvas);
    this.canvas = canvas;
  }

  initialise() {
    const gl = this.ownCanvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      powerPreference: "high-performance",
    });
    if (!gl || gl.isContextLost()) return false;

    this.clean = createProgram(gl, CLEAN_SHADER);
    this.easu = createProgram(gl, EASU_SHADER);
    this.rcas = createProgram(gl, RCAS_SHADER);
    this.shrink = createProgram(gl, SHRINK_TO_FIT_SHADER);
    this.shrinkSizeUniform = gl.getUniformLocation(this.shrink, "size");
    this.smooth = gl.createSampler();
    gl.samplerParameteri(this.smooth, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.samplerParameteri(this.smooth, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.samplerParameteri(this.smooth, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(this.smooth, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.strengthUniform = gl.getUniformLocation(this.clean, "strength");
    this.debandUniform = gl.getUniformLocation(this.clean, "deband");
    this.sizeUniform = gl.getUniformLocation(this.easu, "size");
    this.sharpnessUniform = gl.getUniformLocation(this.rcas, "sharpness");
    this.frame = createTexture(gl);
    this.cleaned = this.target(gl);
    this.upscaled = this.target(gl);
    gl.bindVertexArray(gl.createVertexArray());
    this.gl = gl;
    this.network = null;
    return true;
  }

  // A texture that a pass can draw into.
  target(gl) {
    return { texture: createTexture(gl), framebuffer: gl.createFramebuffer(), width: 0, height: 0 };
  }

  resize(target, width, height) {
    if (target.width === width && target.height === height) return;
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGB10_A2, width, height, 0,
      gl.RGBA, gl.UNSIGNED_INT_2_10_10_10_REV, null
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.texture, 0);
    Object.assign(target, { width, height });
  }

  draw(width, height) {
    const { gl, video } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.frame);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);

    let source = this.frame;
    if (this.cleans) {
      this.resize(this.cleaned, ...this.storedSize());
      this.pass(this.clean, source, this.cleaned, () => {
        gl.uniform1f(this.strengthUniform, this.cleanup);
        gl.uniform1i(this.debandUniform, this.deband);
      });
      source = this.cleaned.texture;
    }

    // At its own size a video is only cleaned up, not resampled or sharpened.
    let [currentWidth, currentHeight] = this.storedSize();
    const scaled = width !== currentWidth || height !== currentHeight;
    this.usesAi = scaled && this.prepareNetwork();
    if (this.usesAi) {
      source = this.network.run(source, currentWidth, currentHeight, this.strength);
      currentWidth *= 2;
      currentHeight *= 2;
    }
    if (width !== currentWidth || height !== currentHeight) {
      this.resize(this.upscaled, width, height);
      const shrink = width < currentWidth;
      if (shrink) gl.bindSampler(0, this.smooth);
      this.pass(shrink ? this.shrink : this.easu, source, this.upscaled, () =>
        gl.uniform2f(shrink ? this.shrinkSizeUniform : this.sizeUniform, width, height)
      );
      gl.bindSampler(0, null);
      source = this.upscaled.texture;
    }

    const screen = { framebuffer: null, width, height };
    this.pass(this.rcas, source, screen, () =>
      gl.uniform1f(this.sharpnessUniform, scaled && !this.usesAi ? this.sharpness : 0)
    );
  }

  // Everything runs in WebGPU, see gpu.js, or in WebGL where that isn't possible.
  // Returns false while WebGPU needs a moment to get ready.
  prepareGpu() {
    if (this.gpuStatus === "unused") this.startGpu();
    return this.gpu ? this.gpu.prepare(this.method) : this.gpuStatus === "failed";
  }

  async startGpu() {
    this.gpuStatus = "starting";
    let gpu = null;
    try {
      gpu = await GpuUpscaler.create();
    } catch (error) {
      console.warn("WebGPU can't be used, so WebGL is:", error);
    }
    if (this.isDisposed) return gpu?.dispose();
    this.gpu = gpu;
    this.gpuStatus = gpu ? "ready" : "failed";
    if (gpu) {
      const start = performance.now();
      gpu.onReady = () => this.render();
      gpu.device.lost.then(() => {
        if (this.gpu !== gpu) return;
        this.gpu = null;
        // After a driver update or the like it can start again.
        this.gpuStatus = performance.now() - start > 10000 ? "unused" : "failed";
        this.render();
      });
      gpu.prepare(this.method);
    }
    this.render();
  }

  // Whether the chosen neural network can be used now. While it is still being
  // compiled, or if this GPU can't run it, FSR does the work.
  prepareNetwork() {
    if (this.method === "fsr" || this.failedMethod === this.method) return false;
    try {
      if (this.network?.name !== this.method) {
        this.network?.dispose();
        this.network = new NeuralUpscaler(this.gl, this.method);
      }
      if (this.network.ready()) return true;
      // Nothing else would redraw a paused video.
      setTimeout(() => this.render(), 100);
    } catch (error) {
      console.error("The neural network can't be used:", error);
      this.failedMethod = this.method;
      this.network = null;
    }
    return false;
  }

  // The size of the frame as stored, before stretching for non-square pixels.
  storedSize() {
    const { video } = this;
    const shown = `${video.videoWidth}x${video.videoHeight}`;
    if (this.stored?.shown !== shown) {
      const frame = new VideoFrame(video);
      const { width, height } = frame.visibleRect;
      frame.close();
      this.stored = { shown, size: [width, height] };
    }
    return this.stored.size;
  }

  pass(program, source, target, setUniforms) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, target.width, target.height);
    gl.bindTexture(gl.TEXTURE_2D, source);
    gl.useProgram(program);
    setUniforms();
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
