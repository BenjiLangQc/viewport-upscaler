"use strict";

/*
 * Finds black bars that are part of the picture above and below a film, by
 * looking at one small copy of the video now and then.
 *
 * It is careful, because a wrong guess would cut off the picture: bars count
 * only once several bright enough moments agree on them, and as soon as
 * anything shows up inside them (a taller scene, subtitles) they are given up
 * for the rest of the video.
 */
const SHRINK_SHADER = `#version 300 es
precision highp float;
uniform sampler2D source;
uniform vec2 size; // of the output
out vec4 color;

void main() {
  color = texelFetch(source, ivec2(gl_FragCoord.xy / size * vec2(textureSize(source, 0))), 0);
}`;

class BlackBarDetector {
  constructor() {
    this.canvas = document.createElement("canvas");
    this.gl = null;
    this.reset();
  }

  // Shrinks the picture on the GPU, so that only a small copy has to be read
  // back; reading a whole 4K frame would make the page stutter.
  read(video, width, height) {
    if (!this.gl) {
      this.gl = this.canvas.getContext("webgl2", { antialias: false, depth: false });
      if (!this.gl) return null;
      this.texture = createTexture(this.gl);
      this.program = createProgram(this.gl, SHRINK_SHADER);
      this.sizeUniform = this.gl.getUniformLocation(this.program, "size");
    }
    const { gl, canvas } = this;
    if (canvas.height !== height) Object.assign(canvas, { width, height });
    gl.viewport(0, 0, width, height);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    gl.useProgram(this.program);
    gl.uniform2f(this.sizeUniform, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const data = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return data;
  }

  reset() {
    this.bars = null; // { top, bottom } as fractions of the picture's height
    this.candidate = null;
    this.agreeing = 0;
    // The smallest bars seen so far; the real ones can't be larger.
    this.limit = { top: 1, bottom: 1 };
  }

  sample(video) {
    const found = this.measure(video);
    if (!found) return;

    this.limit.top = Math.min(this.limit.top, found.top);
    this.limit.bottom = Math.min(this.limit.bottom, found.bottom);

    const fits = (bars) =>
      this.limit.top >= bars.top - found.tolerance &&
      this.limit.bottom >= bars.bottom - found.tolerance;

    if (this.bars && !fits(this.bars)) this.bars = null;
    if (this.candidate && !fits(this.candidate)) this.candidate = null;
    if (this.bars || !found.convincing || !fits(found)) return;

    const same =
      this.candidate &&
      Math.abs(this.candidate.top - found.top) <= found.tolerance &&
      Math.abs(this.candidate.bottom - found.bottom) <= found.tolerance;
    this.agreeing = same ? this.agreeing + 1 : 1;
    this.candidate = { top: found.top, bottom: found.bottom };
    if (this.agreeing >= 3) this.bars = this.candidate;
  }

  measure(video) {
    const width = 64;
    const height = Math.min(video.videoHeight, 1080);
    const data = this.read(video, width, height);
    if (!data) return null;

    // How much of a row is brighter than black, from 0 to 1.
    const lit = (row) => {
      let count = 0;
      for (let i = row * width * 4, end = i + width * 4; i < end; i += 4) {
        if (Math.max(data[i], data[i + 1], data[i + 2]) > 24) count++;
      }
      return count / width;
    };

    let first = 0;
    while (first < height && lit(first) === 0) first++;
    if (first === height) return null; // a black frame says nothing
    let last = height - 1;
    while (lit(last) === 0) last--;

    // One row further in, so that no blurred edge of a bar stays visible.
    const top = first && (first + 1) / height;
    const bottom = height - 1 - last && (height - last) / height;
    const plausible = (bar) => bar > 0.03 && bar < 0.26;
    return {
      top,
      bottom,
      tolerance: 2.5 / height,
      // A film fills the width right up to its bars; a title card does not.
      convincing:
        plausible(top) &&
        plausible(bottom) &&
        Math.abs(top - bottom) < 0.015 &&
        lit(first + 3) > 0.4 &&
        lit(last - 3) > 0.4,
    };
  }
}
