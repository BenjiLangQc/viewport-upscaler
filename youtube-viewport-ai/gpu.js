"use strict";

/*
 * Everything upscaler.js and ai.js do, in WebGPU: cleanup, FSR and the neural
 * networks, which calculate in half precision here and are faster for it. The
 * WebGL code in those files is only used where WebGPU isn't available.
 *
 * It all has to happen here, from the video to the canvas, because copying
 * pictures between WebGL and WebGPU takes longer than the networks do. The EASU
 * and RCAS parts are ports of AMD's code, see the license in upscaler.js.
 */

const GPU_FORMAT = "rgba16float";

const GPU_SETTINGS = `struct Settings {
  size: vec2f, // of the canvas
  detail: f32, // strength of the detail predicted by the network
  cleanup: f32,
  deband: f32,
  sharpness: f32, // of FSR
}`;

// Copies the video, so that it can be read as an ordinary texture. Its colours
// are stored at half the resolution, so they need smooth sampling.
const GPU_LOAD = `
@group(0) @binding(0) var video: texture_external;
@group(0) @binding(1) var smooth_: sampler;
@group(0) @binding(2) var result: texture_storage_2d<${GPU_FORMAT}, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(result);
  if (any(id.xy >= size)) { return; }
  let c = textureSampleBaseClampToEdge(video, smooth_, (vec2f(id.xy) + 0.5) / vec2f(size));
  textureStore(result, id.xy, vec4f(c.rgb, 1.0));
}`;

const GPU_PICTURE = `
fn load(p: vec2i) -> vec3f {
  return textureLoad(source, clamp(p, vec2i(0), vec2i(textureDimensions(source)) - 1), 0).rgb;
}`;

// CLEAN_SHADER of upscaler.js
const GPU_CLEAN = `${GPU_SETTINGS}
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var result: texture_storage_2d<${GPU_FORMAT}, write>;
@group(0) @binding(2) var<uniform> settings: Settings;
${GPU_PICTURE}

fn luma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

fn random(p: vec2f) -> f32 {
  return fract(sin(dot(p, vec2f(12.9898, 78.233))) * 43758.5453);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = vec2i(id.xy);
  if (any(p >= vec2i(textureDimensions(source)))) { return; }
  var c = load(p);

  if (settings.cleanup > 0.0) {
    let range = 0.06 * settings.cleanup;
    let ownLuma = luma(c);
    var lumaSum = vec2f(ownLuma, 1.0);
    var chromaSum = vec4f(c - ownLuma, 1.0);
    for (var y = -2; y <= 2; y++) {
      for (var x = -2; x <= 2; x++) {
        if (x == 0 && y == 0) { continue; }
        let s = load(p + vec2i(x, y));
        let d = (s - c) / range;
        let distance2 = f32(x * x + y * y) / 4.5;
        let l = luma(s);
        lumaSum += vec2f(l, 1.0) * exp(-0.5 * dot(d, d) - distance2);
        chromaSum += vec4f(s - l, 1.0) * exp(-0.5 * dot(d, d) / 9.0 - distance2);
      }
    }
    c = lumaSum.x / lumaSum.y + chromaSum.rgb / chromaSum.a;
  }

  if (settings.deband > 0.0) {
    let at = vec2f(p) + 0.5;
    let angle = 6.2832 * random(at);
    let radius = 4.0 + 12.0 * random(at.yx + 0.5);
    let o = vec2i(round(vec2f(cos(angle), sin(angle)) * radius));
    let n = load(p + o);
    let s = load(p - o);
    let e = load(p + vec2i(-o.y, o.x));
    let w = load(p + vec2i(o.y, -o.x));
    let difference = max(max(abs(n - c), abs(s - c)), max(abs(e - c), abs(w - c)));
    if (all(difference < vec3f(3.0 / 255.0))) { c = 0.25 * (n + s + e + w); }
  }

  textureStore(result, p, vec4f(c, 1.0));
}`;

// Matrices are stored in halves, as Firefox misreads half-precision ones.
const GPU_MATRICES = `enable f16;
struct Half { a: vec4<f16>, b: vec4<f16> }
fn join(x: Half, y: Half) -> mat4x4<f16> {
  return mat4x4<f16>(x.a, x.b, y.a, y.b);
}
const none = vec4<f16>();
`;

const GPU_LAYER_START = `
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(source));
  let p = vec2i(id.xy);
  if (any(p >= size)) { return; }`;

// The networks store their 3x3 weights column by column.
const GPU_EACH_OF_9 = `
  for (var k = 0; k < 9; k++) {
    let q = p + vec2i(k / 3 - 1, k % 3 - 1);`;
const GPU_PICTURE_TEXEL = `
    let v = vec4<f16>(vec4f(textureLoad(source, clamp(q, vec2i(0), size - 1), 0).rgb, 1.0));`;
const GPU_ZERO_OUTSIDE = `
    if (any(q < vec2i(0)) || any(q >= size)) { continue; }`;

const lines = (count, item) => list(count, item).join("\n");

// XS_FIRST and XS_SECOND of ai.js
const GPU_TINY_FIRST = `${GPU_MATRICES}
struct Weights { layer: array<Half, 72>, bias: array<vec4f, 4> }
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var result: texture_storage_2d_array<${GPU_FORMAT}, write>;
@group(0) @binding(2) var<uniform> weights: Weights;
${GPU_LAYER_START}
${lines(4, (o) => `  var o${o} = vec4<f16>(weights.bias[${o}]);`)}
${GPU_EACH_OF_9}${GPU_PICTURE_TEXEL}
${lines(4, (o) => `    o${o} += join(weights.layer[k * 8 + ${o * 2}], weights.layer[k * 8 + ${o * 2 + 1}]) * v;`)}
  }
${lines(4, (o) => `  textureStore(result, p, ${o}, vec4f(o${o}));`)}
}`;

const GPU_TINY_SECOND = `${GPU_MATRICES}
struct Weights {
  mixing: array<Half, 64>,
  spatial: array<vec4f, 72>,
  spatialBias: array<vec4f, 4>,
  mixingBias: array<vec4f, 4>,
}
@group(0) @binding(0) var source: texture_2d_array<f32>;
@group(0) @binding(1) var result: texture_storage_2d_array<${GPU_FORMAT}, write>;
@group(0) @binding(2) var<uniform> weights: Weights;

fn mixing(i: i32) -> mat4x4<f16> {
  return join(weights.mixing[i * 2], weights.mixing[i * 2 + 1]);
}
${GPU_LAYER_START}
${lines(4, (i) => `  var r${i} = vec4<f16>(weights.spatialBias[${i}]);`)}
  var v: vec4<f16>;
${GPU_EACH_OF_9}${GPU_ZERO_OUTSIDE}
${lines(4, (i) => `    v = vec4<f16>(textureLoad(source, q, ${i}, 0));
    r${i} += vec4<f16>(weights.spatial[k * 4 + ${i}]) * max(v, none)
      + vec4<f16>(weights.spatial[k * 4 + ${36 + i}]) * max(-v, none);`)}
  }
  // The network's last four channels are unused, so they aren't computed.
${lines(3, (o) => `  var o${o} = vec4<f16>(weights.mixingBias[${o}]);`)}
${lines(4, (i) => lines(3, (o) => `  o${o} += mixing(${o * 4 + i}) * max(r${i}, none) + mixing(${16 + o * 4 + i}) * max(-r${i}, none);`))}
${lines(3, (o) => `  textureStore(result, p, ${o}, vec4f(o${o}));`)}
}`;

// One convolution of a layered network with so many groups of four channels. It
// also adds its layer's part to the network's result.
const gpuLayer = (groups, matrices, sourceType, body) => `${GPU_MATRICES}
struct Weights {
  layer: array<Half, ${matrices * 2}>,
  last: array<Half, ${groups * 12}>,
  bias: array<vec4f, ${groups}>,
  lastBias: array<vec4f, 3>,
}
@group(0) @binding(0) var source: ${sourceType};
@group(0) @binding(1) var result: texture_storage_2d_array<${GPU_FORMAT}, write>;
@group(0) @binding(2) var sumBefore: texture_2d_array<f32>;
@group(0) @binding(3) var sum: texture_storage_2d_array<${GPU_FORMAT}, write>;
@group(0) @binding(4) var<uniform> weights: Weights;

fn matrix(i: i32) -> mat4x4<f16> {
  return join(weights.layer[i * 2], weights.layer[i * 2 + 1]);
}

fn lastMatrix(i: i32) -> mat4x4<f16> {
  return join(weights.last[i * 2], weights.last[i * 2 + 1]);
}
${GPU_LAYER_START}
  var v: vec4<f16>;
  var a: vec4<f16>;
  var b: vec4<f16>;
${lines(groups, (o) => `  var o${o} = vec4<f16>(weights.bias[${o}]);`)}
${GPU_EACH_OF_9}${body}
  }
${lines(groups, (o) => `  textureStore(result, p, ${o}, vec4f(o${o}));`)}

${lines(3, (s) => `  var s${s} = vec4<f16>(weights.lastBias[${s}] + textureLoad(sumBefore, p, ${s}, 0));`)}
${lines(groups, (o) => `  a = max(o${o}, none); b = max(-o${o}, none);
${lines(3, (s) => {
  const start = s * groups * 2 + o;
  return `  s${s} += lastMatrix(${start}) * a + lastMatrix(${start + groups}) * b;`;
})}`)}
${lines(3, (s) => `  textureStore(sum, p, ${s}, vec4f(s${s}));`)}
}`;

const gpuFirstLayer = (groups) => gpuLayer(groups, groups * 9, "texture_2d<f32>", `${GPU_PICTURE_TEXEL}
${lines(groups, (o) => `    o${o} += matrix(${o * 9} + k) * v;`)}`);

const gpuMiddleLayer = (groups) => gpuLayer(groups, groups * groups * 18, "texture_2d_array<f32>", `${GPU_ZERO_OUTSIDE}
${lines(groups, (i) => `    v = vec4<f16>(textureLoad(source, q, ${i}, 0)); a = max(v, none); b = max(-v, none);
${lines(groups, (o) => {
  const start = (o * groups * 2 + i) * 9;
  return `    o${o} += matrix(${start} + k) * a + matrix(${start + groups * 9} + k) * b;`;
})}`)}`);

// XS_ENLARGE and SHARP_ENLARGE of ai.js
const gpuEnlarge = (plain) => `${GPU_SETTINGS}
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var sum: texture_2d_array<f32>;
@group(0) @binding(2) var result: texture_storage_2d<${GPU_FORMAT}, write>;
@group(0) @binding(3) var<uniform> settings: Settings;
${GPU_PICTURE}
${plain}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = vec2i(id.xy);
  if (any(p >= vec2i(textureDimensions(result)))) { return; }
  let pos = (vec2f(p) + 0.5) * 0.5 - 0.5;
  let c = plain(vec2i(floor(pos)), pos - floor(pos));
  let q = p / 2;
  let i = (p.x & 1) + (p.y & 1) * 2;
  let detail = vec3f(textureLoad(sum, q, 0, 0)[i], textureLoad(sum, q, 1, 0)[i], textureLoad(sum, q, 2, 0)[i]);
  textureStore(result, p, vec4f(clamp(c + detail * settings.detail, vec3f(0.0), vec3f(1.0)), 1.0));
}`;

const GPU_TINY_ENLARGE = gpuEnlarge(`
fn plain(p: vec2i, f: vec2f) -> vec3f {
  return mix(
    mix(load(p), load(p + vec2i(1, 0)), f.x),
    mix(load(p + vec2i(0, 1)), load(p + vec2i(1, 1)), f.x),
    f.y
  );
}`);

const GPU_SHARP_ENLARGE = gpuEnlarge(`
fn cubic(x: f32) -> vec4f {
  let d = abs(vec4f(x + 1.0, x, 1.0 - x, 2.0 - x));
  let near = (1.5 * d - 2.5) * d * d + 1.0;
  let far = ((-0.5 * d + 2.5) * d - 4.0) * d + 2.0;
  return vec4f(far.x, near.y, near.z, far.w);
}

fn plain(p: vec2i, f: vec2f) -> vec3f {
  let wx = cubic(f.x);
  let wy = cubic(f.y);
  var sum = vec3f();
  for (var y = 0; y < 4; y++) {
    for (var x = 0; x < 4; x++) {
      sum += load(p + vec2i(x - 1, y - 1)) * wx[x] * wy[y];
    }
  }
  return sum;
}`);

// To the size of the canvas and onto it: shrink or enlarge, then sharpen.
const GPU_SCREEN = `${GPU_SETTINGS}
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var smooth_: sampler;
@group(0) @binding(2) var<uniform> settings: Settings;
${GPU_PICTURE}

@vertex
fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1) & 2), f32(i & 2)) * 2.0 - 1.0, 0.0, 1.0);
}

// SHRINK_TO_FIT_SHADER of upscaler.js
@fragment
fn shrink(@builtin(position) at: vec4f) -> @location(0) vec4f {
  var sum = vec3f();
  for (var i = 0; i < 4; i++) {
    let o = vec2f(f32(i & 1), f32(i >> 1)) * 0.5 - 0.25;
    sum += textureSampleLevel(source, smooth_, (at.xy + o) / settings.size, 0.0).rgb;
  }
  return vec4f(sum / 4.0, 1.0);
}

fn luma(c: vec3f) -> f32 {
  return c.g + 0.5 * (c.r + c.b);
}

// The direction and strength of an edge around one of the four nearest texels
fn analyse(w: f32, up: f32, left: f32, mid: f32, right: f32, down: f32) -> vec3f {
  let across = vec2f(right, down);
  let before = vec2f(left, up);
  let range = max(abs(across - mid), abs(mid - before));
  let d = across - before;
  let l = select(vec2f(0.0), clamp(abs(d) / max(range, vec2f(1e-9)), vec2f(0.0), vec2f(1.0)), range > vec2f(0.0));
  return vec3f(d, dot(l, l)) * w;
}

fn tap(offset: vec2f, dir: vec2f, len: vec2f, lobe: f32, c: vec3f) -> vec4f {
  let v = vec2f(dot(offset, dir), dot(offset, vec2f(-dir.y, dir.x))) * len;
  let d2 = min(dot(v, v), 1.0 / lobe);
  let base = 0.4 * d2 - 1.0;
  let window = lobe * d2 - 1.0;
  let w = (25.0 / 16.0 * base * base - 9.0 / 16.0) * window * window;
  return vec4f(c * w, w);
}

// EASU_SHADER of upscaler.js
@fragment
fn enlarge(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let pos = at.xy * vec2f(textureDimensions(source)) / settings.size - 0.5;
  let p = vec2i(floor(pos));
  let t = pos - floor(pos);

  let b = load(p + vec2i(0, -1));
  let c = load(p + vec2i(1, -1));
  let e = load(p + vec2i(-1, 0));
  let f = load(p);
  let g = load(p + vec2i(1, 0));
  let h = load(p + vec2i(2, 0));
  let i = load(p + vec2i(-1, 1));
  let j = load(p + vec2i(0, 1));
  let k = load(p + vec2i(1, 1));
  let l = load(p + vec2i(2, 1));
  let n = load(p + vec2i(0, 2));
  let o = load(p + vec2i(1, 2));

  let fL = luma(f);
  let gL = luma(g);
  let jL = luma(j);
  let kL = luma(k);
  let edge = analyse((1.0 - t.x) * (1.0 - t.y), luma(b), luma(e), fL, gL, jL)
    + analyse(t.x * (1.0 - t.y), luma(c), fL, gL, luma(h), kL)
    + analyse((1.0 - t.x) * t.y, fL, luma(i), jL, kL, luma(n))
    + analyse(t.x * t.y, gL, jL, kL, luma(l), luma(o));

  let length2 = dot(edge.xy, edge.xy);
  var dir = vec2f(1.0, 0.0);
  if (length2 >= 1.0 / 32768.0) { dir = edge.xy * inverseSqrt(length2); }
  let len = 0.25 * edge.z * edge.z;
  let stretch = 1.0 / max(abs(dir.x), abs(dir.y));
  let len2 = vec2f(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);
  let lobe = 0.5 + (0.21 - 0.5) * len;

  let sum = tap(vec2f(0.0, -1.0) - t, dir, len2, lobe, b)
    + tap(vec2f(1.0, -1.0) - t, dir, len2, lobe, c)
    + tap(vec2f(-1.0, 0.0) - t, dir, len2, lobe, e)
    + tap(vec2f(0.0, 0.0) - t, dir, len2, lobe, f)
    + tap(vec2f(1.0, 0.0) - t, dir, len2, lobe, g)
    + tap(vec2f(2.0, 0.0) - t, dir, len2, lobe, h)
    + tap(vec2f(-1.0, 1.0) - t, dir, len2, lobe, i)
    + tap(vec2f(0.0, 1.0) - t, dir, len2, lobe, j)
    + tap(vec2f(1.0, 1.0) - t, dir, len2, lobe, k)
    + tap(vec2f(2.0, 1.0) - t, dir, len2, lobe, l)
    + tap(vec2f(0.0, 2.0) - t, dir, len2, lobe, n)
    + tap(vec2f(1.0, 2.0) - t, dir, len2, lobe, o);

  let lo = min(min(f, g), min(j, k));
  let hi = max(max(f, g), max(j, k));
  return vec4f(clamp(sum.rgb / sum.a, lo, hi), 1.0);
}

// RCAS_SHADER of upscaler.js
@fragment
fn sharpen(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let p = vec2i(at.xy);
  let b = load(p + vec2i(0, -1));
  let d = load(p + vec2i(-1, 0));
  let e = load(p);
  let f = load(p + vec2i(1, 0));
  let h = load(p + vec2i(0, 1));

  let around = vec4f(luma(b), luma(d), luma(f), luma(h));
  let eL = luma(e);
  let highest = max(max(max(around.x, around.y), max(around.z, around.w)), eL);
  let lowest = min(min(min(around.x, around.y), min(around.z, around.w)), eL);
  let range = highest - lowest;
  var noise = 0.0;
  if (range > 0.0) { noise = clamp(abs(dot(around, vec4f(0.25)) - eL) / range, 0.0, 1.0); }

  let lo = min(min(b, d), min(f, h));
  let hi = max(max(b, d), max(f, h));
  let hitMin = lo / max(4.0 * hi, vec3f(1e-5));
  let hitMax = (1.0 - hi) / min(4.0 * lo - 4.0, vec3f(-1e-5));
  let limits = max(-hitMin, hitMax);
  let lobe = clamp(max(limits.r, max(limits.g, limits.b)), -0.1875, 0.0)
    * settings.sharpness * (1.0 - 0.5 * noise);
  let result = (lobe * (b + d + f + h) + e) / (4.0 * lobe + 1.0);

  let dither = fract(52.9829189 * fract(dot(at.xy, vec2f(0.06711056, 0.00583715)))) - 0.5;
  return vec4f(result + dither / 255.0, 1.0);
}`;

function gpuTexture(device, width, height, layers) {
  const { TEXTURE_BINDING, STORAGE_BINDING, RENDER_ATTACHMENT } = GPUTextureUsage;
  return device.createTexture({
    size: [width, height, layers ?? 1],
    format: GPU_FORMAT,
    usage: TEXTURE_BINDING | STORAGE_BINDING | RENDER_ATTACHMENT,
  });
}

function gpuBuffer(device, size) {
  return device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
}

// Doesn't hold up the page, unless something is drawn in the meantime.
function gpuCompile(device, code) {
  const module = device.createShaderModule({ code });
  return device.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint: "main" } });
}

// Textures are given as they are, or as [texture] to bind all of their layers.
function gpuBind(device, pass, pipeline, resources) {
  const view = (resource) => {
    if (resource instanceof GPUTexture) return resource.createView();
    if (Array.isArray(resource)) return resource[0].createView({ dimension: "2d-array" });
    if (resource instanceof GPUBuffer) return { buffer: resource };
    return resource;
  };
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: resources.map((resource, binding) => ({ binding, resource: view(resource) })),
  }));
}

// Runs a compute shader once for every pixel.
function gpuCompute(device, encoder, pipeline, resources, width, height) {
  const pass = encoder.beginComputePass();
  gpuBind(device, pass, pipeline, resources);
  pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
  pass.end();
}

// One of the networks of ai.js, which describes them.
class GpuNetwork {
  constructor(device, name) {
    this.device = device;
    this.name = name;
    this.status = "compiling"; // or "ready", "failed"
    this.width = 0;
    this.height = 0;
    this.textures = [];
    this.buffers = [];
    this.groups = { xs: 4, s: 2, m: 4, l: 7 }[name];
    const weights = readWeights(AI_WEIGHTS[name]);
    if (name === "xs") this.loadTiny(weights);
    else this.loadLayered(weights);
  }

  async compile() {
    const { name, groups } = this;
    const shaders = name === "xs"
      ? [GPU_TINY_FIRST, GPU_TINY_SECOND, GPU_TINY_ENLARGE]
      : [gpuFirstLayer(groups), gpuMiddleLayer(groups), GPU_SHARP_ENLARGE];
    [this.first, this.next, this.enlarge] = await Promise.all(
      shaders.map((code) => gpuCompile(this.device, code))
    );
  }

  // A buffer laid out like a shader's Weights: matrices, then vectors.
  store(matrices, vectors) {
    const join = (arrays) => arrays.flatMap((values) => [...values]);
    const half = new Float16Array(join(matrices));
    const full = new Float32Array(join(vectors));
    const buffer = gpuBuffer(this.device, half.byteLength + full.byteLength);
    this.device.queue.writeBuffer(buffer, 0, half);
    this.device.queue.writeBuffer(buffer, half.byteLength, full);
    this.buffers.push(buffer);
  }

  loadTiny({ stem, block0_dw: spatial, block0_pw: mixing }) {
    this.store([stem.weights], [stem.bias]);
    this.store([mixing.weights], [spatial.weights, spatial.bias, mixing.bias]);
  }

  loadLayered(layers) {
    const parts = (name, count) => list(count, (i) => layers[name + (i || "")]);
    const last = parts("conv2d_last_tf", 3);
    for (let i = 0; i < 7; i++) {
      const own = parts(i ? `conv2d_${i}_tf` : "conv2d_tf", this.groups);
      // The last convolution has weights for each layer in turn.
      const size = this.groups * 2 * 16;
      this.store(
        [...own.map((part) => part.weights), ...last.map((part) => part.weights.subarray(i * size, (i + 1) * size))],
        [...own.map((part) => part.bias), ...last.map((part) => (i ? new Float32Array(4) : part.bias))]
      );
    }
  }

  dispose() {
    for (const resource of [...this.textures, ...this.buffers]) resource.destroy();
    this.textures = [];
  }

  resize(width, height) {
    if (this.width === width && this.height === height) return;
    for (const texture of this.textures) texture.destroy();
    this.textures = [];
    const create = (...size) => {
      const texture = gpuTexture(this.device, ...size);
      this.textures.push(texture);
      return texture;
    };
    const isTiny = this.name === "xs";
    this.layers = list(isTiny ? 1 : 2, () => create(width, height, this.groups));
    // Of three, nothing is ever written to the last one: it stays zero.
    this.sums = list(isTiny ? 1 : 3, () => create(width, height, 3));
    this.output = create(width * 2, height * 2);
    Object.assign(this, { width, height });
  }

  // Returns a texture with the picture at twice its size.
  run(encoder, picture, width, height, settings) {
    this.resize(width, height);
    const { layers, sums, buffers, output } = this;
    const compute = (pipeline, resources, scale = 1) =>
      gpuCompute(this.device, encoder, pipeline, resources, width * scale, height * scale);
    if (this.name === "xs") {
      compute(this.first, [picture, layers, buffers[0]]);
      compute(this.next, [layers, sums, buffers[1]]);
    } else {
      buffers.forEach((weights, i) => {
        const [now, before] = [i % 2, 1 - (i % 2)];
        if (i) compute(this.next, [[layers[before]], [layers[now]], [sums[before]], [sums[now]], weights]);
        else compute(this.first, [picture, [layers[now]], [sums[2]], [sums[now]], weights]);
      });
    }
    compute(this.enlarge, [picture, sums, output, settings], 2);
    return output;
  }
}

class GpuUpscaler {
  // Resolves to null where this can't be used.
  static async create() {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter?.features.has("shader-f16") || adapter.info?.isFallbackAdapter) return null;
    const device = await adapter.requestDevice({
      requiredFeatures: ["shader-f16"],
      requiredLimits: { maxTextureDimension2D: adapter.limits.maxTextureDimension2D },
    });
    try {
      if (!device.importExternalTexture) throw new Error("Videos can't be read in WebGPU");
      const upscaler = new GpuUpscaler(device);
      await upscaler.compile();
      return upscaler;
    } catch (error) {
      device.destroy();
      throw error;
    }
  }

  constructor(device) {
    this.device = device;
    this.network = null;
    this.onReady = () => {}; // prepare() would return true now
    this.canvas = document.createElement("canvas");
    this.context = this.canvas.getContext("webgpu");
    this.canvasFormat = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({ device, format: this.canvasFormat, alphaMode: "opaque" });
    this.smooth = device.createSampler({ minFilter: "linear", magFilter: "linear" });
    this.settings = gpuBuffer(device, 32);
  }

  async compile() {
    const { device } = this;
    const module = device.createShaderModule({ code: GPU_SCREEN });
    const visibility = GPUShaderStage.FRAGMENT;
    const layout = device.createPipelineLayout({
      bindGroupLayouts: [
        device.createBindGroupLayout({
          entries: [
            { binding: 0, visibility, texture: {} },
            { binding: 1, visibility, sampler: {} },
            { binding: 2, visibility, buffer: {} },
          ],
        }),
      ],
    });
    const screen = (entryPoint, format) =>
      device.createRenderPipelineAsync({
        layout,
        vertex: { module, entryPoint: "corner" },
        fragment: { module, entryPoint, targets: [{ format }] },
      });
    [this.load, this.clean, this.shrink, this.enlarge, this.sharpen] = await Promise.all([
      gpuCompile(device, GPU_LOAD),
      gpuCompile(device, GPU_CLEAN),
      screen("shrink", GPU_FORMAT),
      screen("enlarge", GPU_FORMAT),
      screen("sharpen", this.canvasFormat),
    ]);
  }

  // The canvas may still be on the page: upscaler.js replaces it.
  dispose() {
    this.device.destroy();
  }

  // Gets the method's network, if it has one. Returns false while that is being
  // compiled. Nothing should be drawn then: the page would stall until it's done.
  prepare(method) {
    const name = method === "fsr" ? undefined : method;
    if (this.network?.name !== name) {
      this.network?.dispose();
      this.network = name ? this.startNetwork(name) : null;
    }
    return this.network?.status !== "compiling";
  }

  startNetwork(name) {
    const network = new GpuNetwork(this.device, name);
    const finish = (status) => {
      network.status = status;
      if (this.network === network) this.onReady();
    };
    network.compile().then(
      () => finish("ready"),
      (error) => {
        console.error("The neural network can't be used, so FSR is:", error);
        finish("failed");
      }
    );
    return network;
  }

  // The texture of that name, made anew when its size changes.
  texture(name, width, height) {
    const texture = this[name];
    if (texture?.width === width && texture.height === height) return texture;
    texture?.destroy();
    return (this[name] = gpuTexture(this.device, width, height));
  }

  render(encoder, pipeline, source, target) {
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: target.createView(), loadOp: "clear", storeOp: "store" }],
    });
    gpuBind(this.device, pass, pipeline, [source, this.smooth, this.settings]);
    pass.draw(3);
    pass.end();
  }

  // Draws the video, whose frames are stored at the given size, to the canvas.
  // Returns whether a neural network did it.
  draw(video, [width, height], { sharpness, strength, cleanup, deband }) {
    const { device, canvas, settings, network } = this;
    // At its own size a video is only cleaned up, not resampled or sharpened.
    const scaled = canvas.width !== width || canvas.height !== height;
    const usesAi = scaled && network?.status === "ready";
    device.queue.writeBuffer(settings, 0, new Float32Array([
      canvas.width, canvas.height, strength, cleanup, deband ? 1 : 0, scaled && !usesAi ? sharpness : 0, 0, 0,
    ]));

    const encoder = device.createCommandEncoder();
    let picture = this.texture("frame", width, height);
    const frame = device.importExternalTexture({ source: video });
    gpuCompute(device, encoder, this.load, [frame, this.smooth, picture], width, height);
    if (cleanup > 0 || deband) {
      const cleaned = this.texture("cleaned", width, height);
      gpuCompute(device, encoder, this.clean, [picture, cleaned, settings], width, height);
      picture = cleaned;
    }
    if (usesAi) picture = network.run(encoder, picture, width, height, settings);
    if (picture.width !== canvas.width || picture.height !== canvas.height) {
      const fitted = this.texture("fitted", canvas.width, canvas.height);
      this.render(encoder, canvas.width < picture.width ? this.shrink : this.enlarge, picture, fitted);
      picture = fitted;
    }
    this.render(encoder, this.sharpen, picture, this.context.getCurrentTexture());
    device.queue.submit([encoder.finish()]);
    return usesAi;
  }
}
