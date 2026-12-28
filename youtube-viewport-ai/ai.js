"use strict";

/*
 * Doubles a picture's size with one of WebSR's small neural networks
 * (https://github.com/sb2702/websr, MIT; see ai-weights.js), as fragment
 * shaders. The networks predict what to add to a plainly enlarged picture.
 *
 *   xs:      3x3 convolution to 16 channels, then a 3x3 and a 1x1 one.
 *   s, m, l: seven 3x3 convolutions of 8, 16 or 28 channels, then a 1x1 one
 *            over all seven. That one is added up layer by layer, so that only
 *            two layers have to be in memory at a time.
 *
 * Channels are kept in groups of four, one texture each. Both positive and
 * negative parts of every value are used ("CReLU"), with separate weights.
 */

const AI_COMMON = `#version 300 es
precision highp float;
precision highp sampler2D;

// Outside the picture this is zero, as it was in training.
vec4 at(sampler2D t, ivec2 p) {
  return texelFetch(t, p, 0);
}

// The networks store their 3x3 weights column by column.
ivec2 offset(int k) {
  return ivec2(k / 3 - 1, k % 3 - 1);
}
`;

const AI_PICTURE = `
vec4 picture(sampler2D t, ivec2 p) {
  return vec4(texelFetch(t, clamp(p, ivec2(0), textureSize(t, 0) - 1), 0).rgb, 1.0);
}
`;

const XS_FIRST = `${AI_COMMON}${AI_PICTURE}
uniform sampler2D t0;
uniform mat4 weights[36];
uniform vec4 bias[4];
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
layout(location = 3) out vec4 o3;

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  o0 = bias[0]; o1 = bias[1]; o2 = bias[2]; o3 = bias[3];
  for (int k = 0; k < 9; k++) {
    vec4 v = picture(t0, p + offset(k));
    o0 += weights[k * 4] * v;
    o1 += weights[k * 4 + 1] * v;
    o2 += weights[k * 4 + 2] * v;
    o3 += weights[k * 4 + 3] * v;
  }
}`;

const XS_SECOND = `${AI_COMMON}
uniform sampler2D t0, t1, t2, t3;
uniform vec4 spatial[72];
uniform vec4 spatialBias[4];
uniform mat4 mixing[32];
uniform vec4 mixingBias[4];
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 r[4] = vec4[4](spatialBias[0], spatialBias[1], spatialBias[2], spatialBias[3]);
  for (int k = 0; k < 9; k++) {
    ivec2 q = p + offset(k);
    vec4 v0 = at(t0, q), v1 = at(t1, q), v2 = at(t2, q), v3 = at(t3, q);
    r[0] += spatial[k * 4] * max(v0, 0.0) + spatial[36 + k * 4] * max(-v0, 0.0);
    r[1] += spatial[k * 4 + 1] * max(v1, 0.0) + spatial[37 + k * 4] * max(-v1, 0.0);
    r[2] += spatial[k * 4 + 2] * max(v2, 0.0) + spatial[38 + k * 4] * max(-v2, 0.0);
    r[3] += spatial[k * 4 + 3] * max(v3, 0.0) + spatial[39 + k * 4] * max(-v3, 0.0);
  }
  // The network's last four channels are unused, so they aren't computed.
  o0 = mixingBias[0]; o1 = mixingBias[1]; o2 = mixingBias[2];
  for (int i = 0; i < 4; i++) {
    vec4 above = max(r[i], 0.0), below = max(-r[i], 0.0);
    o0 += mixing[i] * above + mixing[16 + i] * below;
    o1 += mixing[4 + i] * above + mixing[20 + i] * below;
    o2 += mixing[8 + i] * above + mixing[24 + i] * below;
  }
}`;

// Shaders of the layered networks. A shader reads some groups of four channels
// and writes at most OUTPUTS others; more weights don't fit into its uniforms.
const OUTPUTS = 2;
const list = (count, item) => Array.from({ length: count }, (_, i) => item(i));
const samplers = (count) => `uniform sampler2D ${list(count, (i) => `t${i}`).join(", ")};`;
const targets = (count) =>
  list(count, (i) => `layout(location = ${i}) out vec4 o${i};`).join("\n");

const firstLayer = (outputs) => `${AI_COMMON}${AI_PICTURE}
${samplers(1)}
uniform mat4 weights[${outputs * 9}];
uniform vec4 bias[${outputs}];
${targets(outputs)}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ${list(outputs, (o) => `o${o} = bias[${o}];`).join(" ")}
  for (int k = 0; k < 9; k++) {
    vec4 v = picture(t0, p + offset(k));
    ${list(outputs, (o) => `o${o} += weights[${o * 9} + k] * v;`).join("\n    ")}
  }
}`;

const middleLayer = (inputs, outputs) => `${AI_COMMON}
${samplers(inputs)}
uniform mat4 weights[${inputs * outputs * 18}];
uniform vec4 bias[${outputs}];
${targets(outputs)}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 v, a, b;
  ${list(outputs, (o) => `o${o} = bias[${o}];`).join(" ")}
  for (int k = 0; k < 9; k++) {
    ivec2 q = p + offset(k);
${list(inputs, (i) => {
  const lines = list(outputs, (o) => {
    const start = (o * inputs * 2 + i) * 9;
    return `    o${o} += weights[${start} + k] * a + weights[${start + inputs * 9} + k] * b;`;
  });
  return `    v = at(t${i}, q); a = max(v, 0.0); b = max(-v, 0.0);\n${lines.join("\n")}`;
}).join("\n")}
  }
}`;

// One layer's part of the result, to be added to the others'.
const resultPart = (inputs) => `${AI_COMMON}
${samplers(inputs)}
uniform mat4 weights[${inputs * 6}];
uniform vec4 bias[3];
${targets(3)}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 v, a, b;
  o0 = bias[0]; o1 = bias[1]; o2 = bias[2];
${list(inputs, (i) => {
  const lines = list(3, (o) => {
    const start = o * inputs * 2 + i;
    return `  o${o} += weights[${start}] * a + weights[${start + inputs}] * b;`;
  });
  return `  v = texelFetch(t${i}, p, 0); a = max(v, 0.0); b = max(-v, 0.0);\n${lines.join("\n")}`;
}).join("\n")}
}`;

// Each pixel became 2x2: its three textures hold red, green and blue for those.
const enlarge = (base) => `${AI_COMMON}${AI_PICTURE}
uniform sampler2D t0, t1, t2, t3;
uniform float strength; // of the predicted detail
out vec4 color;

${base}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 q = p / 2;
  int i = (p.x & 1) + (p.y & 1) * 2;
  vec3 detail = vec3(texelFetch(t0, q, 0)[i], texelFetch(t1, q, 0)[i], texelFetch(t2, q, 0)[i]);
  color = vec4(plain(gl_FragCoord.xy * 0.5 - 0.5) + detail * strength, 1.0);
}`;

const XS_ENLARGE = enlarge(`vec3 plain(vec2 pos) {
  ivec2 p = ivec2(floor(pos));
  vec2 f = pos - floor(pos);
  return mix(
    mix(picture(t3, p), picture(t3, p + ivec2(1, 0)), f.x),
    mix(picture(t3, p + ivec2(0, 1)), picture(t3, p + ivec2(1, 1)), f.x),
    f.y
  ).rgb;
}`);

const SHARP_ENLARGE = enlarge(`// Catmull-Rom
vec4 cubic(float x) {
  vec4 d = abs(vec4(x + 1.0, x, 1.0 - x, 2.0 - x));
  vec4 near = (1.5 * d - 2.5) * d * d + 1.0;
  vec4 far = ((-0.5 * d + 2.5) * d - 4.0) * d + 2.0;
  return vec4(far.x, near.y, near.z, far.w);
}

vec3 plain(vec2 pos) {
  ivec2 p = ivec2(floor(pos));
  vec2 f = pos - floor(pos);
  vec4 wx = cubic(f.x), wy = cubic(f.y);
  vec3 sum = vec3(0.0);
  for (int y = 0; y < 4; y++) {
    for (int x = 0; x < 4; x++) {
      sum += picture(t3, p + ivec2(x - 1, y - 1)).rgb * wx[x] * wy[y];
    }
  }
  return sum;
}`);

// Reads WebSR's file format: named layers of weights and biases.
function readWeights(base64) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const layers = {};
  let at = 12; // after "A4K", the version and the number of layers
  const next = () => view.getUint32((at += 4) - 4, true);
  const floats = (count) => {
    const values = new Float32Array(bytes.slice(at, at + count * 4).buffer);
    at += count * 4;
    return values;
  };
  for (let left = view.getUint32(8, true); left > 0; left--) {
    const length = next();
    const name = new TextDecoder().decode(bytes.subarray(at, at + length));
    at += length;
    const sizes = [next(), next()];
    layers[name] = { weights: floats(sizes[0]), bias: floats(sizes[1]) };
  }
  return layers;
}

class NeuralUpscaler {
  constructor(gl, name) {
    this.gl = gl;
    this.name = name;
    this.width = 0;
    this.height = 0;
    this.programs = new Map(); // by shader
    this.nextStep = 0;
    this.isReady = false;
    if (!gl.getExtension("EXT_color_buffer_float")) throw new Error("Float textures can't be drawn to");

    this.layers = [];
    this.passes = [];
    const weights = readWeights(AI_WEIGHTS[name]);
    if (name === "xs") this.buildTiny(weights);
    else this.buildLayered(weights, { s: 2, m: 4, l: 7 }[name]);
    this.output = { textures: [createTexture(gl)], framebuffer: gl.createFramebuffer() };
  }

  buildTiny(w) {
    const [first] = this.layer(4, 4);
    const [second] = this.layer(3, 3);
    this.passes.push(
      { shader: XS_FIRST, target: first, matrices: { weights: w.stem.weights }, vectors: { bias: w.stem.bias } },
      {
        shader: XS_SECOND,
        inputs: first.textures,
        target: second,
        matrices: { mixing: w.block0_pw.weights },
        vectors: {
          spatial: w.block0_dw.weights,
          spatialBias: w.block0_dw.bias,
          mixingBias: w.block0_pw.bias,
        },
      }
    );
    this.result = second;
    this.enlarge = XS_ENLARGE;
  }

  buildLayered(w, groups) {
    // The weights or biases of some of a layer's groups, one after the other.
    const join = (name, from, count, key, pick = (values) => values) =>
      Float32Array.from(list(count, (i) => [...pick(w[name + (from + i || "")][key])]).flat());

    const pair = [this.layer(groups, OUTPUTS), this.layer(groups, OUTPUTS)];
    const [result] = this.layer(3, 3);
    const texturesOf = (layer) => layer.flatMap((target) => target.textures);

    for (let i = 0; i < 7; i++) {
      const name = i ? `conv2d_${i}_tf` : "conv2d_tf";
      const layer = pair[i % 2];
      layer.forEach((target, part) => {
        const count = target.textures.length;
        this.passes.push({
          shader: i ? middleLayer(groups, count) : firstLayer(count),
          inputs: i ? texturesOf(pair[1 - (i % 2)]) : undefined,
          target,
          matrices: { weights: join(name, part * OUTPUTS, count, "weights") },
          vectors: { bias: join(name, part * OUTPUTS, count, "bias") },
        });
      });

      // The last convolution has weights for each layer in turn.
      const size = groups * 2 * 16;
      const ofLayer = (values) => values.subarray(i * size, (i + 1) * size);
      this.passes.push({
        shader: resultPart(groups),
        inputs: texturesOf(layer),
        target: result,
        matrices: { weights: join("conv2d_last_tf", 0, 3, "weights", ofLayer) },
        vectors: { bias: i ? new Float32Array(12) : join("conv2d_last_tf", 0, 3, "bias") },
        adds: i > 0,
      });
    }
    this.result = result;
    this.enlarge = SHARP_ENLARGE;
  }

  // Textures for a number of groups of channels, drawn to a few at a time.
  layer(groups, atOnce) {
    const { gl } = this;
    const targets = [];
    for (let left = groups; left > 0; left -= atOnce) {
      targets.push({
        textures: list(Math.min(left, atOnce), () => createTexture(gl)),
        framebuffer: gl.createFramebuffer(),
      });
    }
    this.layers.push(...targets);
    return targets;
  }

  // Compiling takes a moment and holds up the page, so this does one shader at
  // a time: call it until it returns true. Equal shaders are compiled once.
  ready() {
    if (this.isReady) return true;
    if (performance.now() < this.nextStep) return false;
    const { gl, programs } = this;
    const shaders = [...this.passes.map((pass) => pass.shader), this.enlarge];
    const next = shaders.find((shader) => !programs.has(shader));
    if (next) {
      programs.set(next, createProgram(gl, next));
      this.nextStep = performance.now() + 120;
      return false;
    }
    this.isReady = true;
    return true;
  }

  dispose() {
    const { gl } = this;
    for (const program of this.programs.values()) gl.deleteProgram(program);
    for (const { textures, framebuffer } of [...this.layers, this.output]) {
      gl.deleteFramebuffer(framebuffer);
      for (const texture of textures) gl.deleteTexture(texture);
    }
  }

  resize(width, height) {
    if (this.width === width && this.height === height) return;
    const { gl } = this;
    const allocate = ({ textures, framebuffer }, format, type, w, h) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      textures.forEach((texture, i) => {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, format, w, h, 0, gl.RGBA, type, null);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, texture, 0);
      });
      gl.drawBuffers(textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    };
    for (const layer of this.layers) allocate(layer, gl.RGBA16F, gl.HALF_FLOAT, width, height);
    allocate(this.output, gl.RGB10_A2, gl.UNSIGNED_INT_2_10_10_10_REV, width * 2, height * 2);
    Object.assign(this, { width, height });
  }

  // Returns a texture with the picture at twice its size. The strength, from 0
  // to 1, says how much of the detail predicted by the network to add.
  run(picture, width, height, strength) {
    const { gl } = this;
    this.resize(width, height);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (const { shader, inputs, target, matrices, vectors, adds } of this.passes) {
      const program = this.programs.get(shader);
      gl.useProgram(program);
      for (const [name, values] of Object.entries(matrices)) {
        gl.uniformMatrix4fv(gl.getUniformLocation(program, name), false, values);
      }
      for (const [name, values] of Object.entries(vectors)) {
        gl.uniform4fv(gl.getUniformLocation(program, name), values);
      }
      if (adds) gl.enable(gl.BLEND);
      this.draw(program, inputs ?? [picture], target, width, height);
      gl.disable(gl.BLEND);
    }
    const enlarge = this.programs.get(this.enlarge);
    gl.useProgram(enlarge);
    gl.uniform1f(gl.getUniformLocation(enlarge, "strength"), strength);
    this.draw(enlarge, [...this.result.textures, picture], this.output, width * 2, height * 2);
    return this.output.textures[0];
  }

  draw(program, inputs, target, width, height) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, width, height);
    gl.useProgram(program);
    inputs.forEach((texture, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(gl.getUniformLocation(program, `t${i}`), i);
    });
    gl.activeTexture(gl.TEXTURE0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
