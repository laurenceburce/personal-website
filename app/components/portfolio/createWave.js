import createWaterSurface from "./waterSurface.mjs";
import createWavePattern from "./wavePattern.mjs";

// Reuse this visit's scatter when switching between compact and wide layouts.
function generatePoints(compact, seed) {
  const rows = compact ? 96 : 144;
  const columns = compact ? 228 : 512;
  const points = new Float32Array(rows * columns * 4);
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  let p = 0;
  for (let row = 0; row < rows; row++) {
    // Sample more densely near the horizon, with a loose scatter along rows.
    const distance = 0.19 + 0.92 * (row / rows) ** 1.55;
    const z = 0.59 / distance;
    const offset = random();
    for (let i = 0; i < columns; i++) {
      points[p++] = ((i + offset + random() - 0.5) / columns - 0.5) * 2.32 * z;
      points[p++] = z * (1 + (random() - 0.5) * 0.006);
      points[p++] = random() - 0.5;
      points[p++] = random();
    }
  }
  return points;
}

const vertexSource = `
#if __VERSION__ >= 300
  in vec4 particle;
  in vec3 previous;
  out vec3 response;
  out vec4 tint;
#else
  attribute vec4 particle;
  varying vec4 tint;
#endif
  uniform float scale, span, light, dt, activePointer;
  uniform vec4 waves[6]; // x and z frequencies, phase, amplitude
  uniform vec2 eye, viewport;
  uniform vec4 cursor;
  uniform sampler2D water;
  uniform vec4 waterGrid;

  float waterHeight(vec2 surface) {
    if (cursor.w == 0.0) return 0.0;
    vec2 uv = surface * waterGrid.xy + waterGrid.zw;
#if __VERSION__ >= 300
    vec2 packedHeight = texture(water, uv).rg;
#else
    vec2 packedHeight = texture2D(water, uv).ra;
#endif
    // The two channels interpolate together, retaining subpixel precision.
    return (dot(packedHeight, vec2(65280.0, 255.0)) - 32768.0) / 128.0;
  }

  // Measure proximity to the individual moving point in CSS pixels. Some
  // points stay close to their row so the wave remains intact under a hold.
  vec3 interact(vec2 position, float mobility) {
    if (cursor.w == 0.0) return vec3(0.0);
    vec3 state = vec3(0.0);
#if __VERSION__ >= 300
    state = previous;
#endif
    vec2 delta = position + state.xy - cursor.xy;
    float distance = length(delta);
    float proximity = max(0.0, 1.0 - distance / cursor.z);
    float recovery = 2.6 + 1.2 * particle.w;
    vec2 direction = delta * inversesqrt(100.0 + distance * distance);
    vec2 push = direction * (80.0 * mobility * proximity * proximity);
#if __VERSION__ >= 300
    // Integrate the background's repulsion with a restoring force towards
    // the point's own moving wave position. Releasing stops the push.
    state.xy = mix(state.xy, activePointer * push / recovery, 1.0 - exp(-recovery * dt));
    state.z = mix(state.z, activePointer * proximity, 1.0 - exp(-10.0 * dt));
    return state;
#else
    // WebGL 1 has no transform feedback. Ease towards the same equilibrium.
    return vec3(push / recovery, proximity) * cursor.w;
#endif
  }

  float phase(vec4 wave, vec2 position) {
    return dot(wave.xy, position) + wave.z;
  }

  void main() {
    float z = particle.y;
    vec2 point = vec2(particle.x * span, z);
    float bend = waves[4].w * sin(phase(waves[4], point));
    float swell = sin(phase(waves[0], point) + bend);
    float fold = sin(phase(waves[1], point) + 1.18 * swell);
    float ripple = sin(phase(waves[2], point) + 1.5 * fold);
    float height = waves[0].w * swell + waves[1].w * fold + waves[2].w * ripple
                 + waves[3].w * sin(phase(waves[3], point) + 2.7 * swell)
                 + 0.008 * particle.z;
    float depth = 0.59 / z;
    float u = (particle.x - eye.x) / z;
    // Sample in the undisturbed water, so the front travels across ridges
    // without chasing the particles it has already pushed up.
    vec2 surface = vec2(0.5 * u + 0.5, 0.04 + (0.59 + eye.y - 0.38 * height) / z);
    float lift = waterHeight(surface * viewport);
    float limit = min(60.0, viewport.y * 0.14);
    lift *= limit * inversesqrt(limit * limit + lift * lift);
    float weight = smoothstep(0.19, 0.34, depth) * (1.0 - smoothstep(0.78, 1.08, depth));
    height += lift * z / viewport.y * weight;
    float v = 0.04 + (0.59 - height + eye.y) / z;
    float seed = smoothstep(0.17, 0.99, fract(37.23 * particle.z + 13.49 * particle.w));
    float mobility = 0.015 + 1.42 * seed * seed;
    // Let fast-moving crests stay connected while points scatter under a hold.
    mobility *= 1.0 - 0.6 * smoothstep(4.0, 29.0, abs(lift));
    vec3 local = interact(vec2(0.5 * u + 0.5, v) * viewport, mobility);
#if __VERSION__ >= 300
    response = local;
#endif
    vec2 shift = local.xy / viewport;
    gl_Position = vec4(u + 2.0 * shift.x, 1.0 - 2.0 * (v + shift.y), 0.0, 1.0);

    // A narrow focal plane keeps the central crests sharp. Spread the light
    // over a wider point sprite as it moves out of focus in either direction.
    float nearBlur = smoothstep(0.55, 1.03, depth);
    float farBlur = 1.0 - smoothstep(0.19, 0.37, depth);
    float blur = 22.0 * nearBlur + 5.5 * farBlur;
    float size = 1.9 + 2.0 * particle.w + 1.8 * depth;
    float front = smoothstep(3.0, 39.0, lift) * weight;
    float glow = local.z * (0.68 * local.z + 0.46 * seed) + 0.19 * front;
    gl_PointSize = (size + blur + 1.8 * glow) * scale;
    float crest = smoothstep(-0.10, 0.135, height);
    float spark = 0.18 + 0.82 * particle.w * particle.w;
    float band = 0.5 + 0.5 * cos(phase(waves[5], point) + 1.2 * swell + 0.6 * fold);
    float power = spark * (0.32 + 0.87 * crest) * (0.18 + waves[5].w * band * band);
    power *= (1.0 - smoothstep(0.81, 1.11, depth)) / (1.0 + 0.095 * blur * blur);
    power *= 1.0 - 0.48 * farBlur;
    power *= 1.0 + 0.65 * glow + 0.55 * front;
    vec3 cyan = mix(vec3(0.025, 0.38, 0.82), vec3(0.14, 0.98, 1.0), crest);
    vec3 teal = mix(vec3(0.06, 0.33, 0.60), vec3(0.0, 0.60, 0.65), crest);
    tint = vec4(mix(cyan, teal, light), power);
  }
`;

const fragmentSource = `
  precision mediump float;
#if __VERSION__ >= 300
  in vec4 tint;
  out vec4 color;
#else
  varying vec4 tint;
  #define color gl_FragColor
#endif
  void main() {
    vec2 d = gl_PointCoord * 2.0 - 1.0;
    float r = dot(d, d);
    float alpha = tint.a * (exp(-4.8 * r) + 0.08 * max(0.0, 1.0 - r));
    color = vec4(tint.rgb * alpha, alpha);
  }
`;

function waterTexture(gl, persistent) {
  const texture = gl.createTexture();
  const format = persistent ? gl.RG : gl.LUMINANCE_ALPHA;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  let surface, data;
  return {
    resize(width, height, grid) {
      surface = createWaterSurface(width, height);
      const { cols, rows, cell, offset } = surface;
      data = new Uint8Array(cols * rows * 2);
      // A frame can render before the first simulation step after resizing.
      for (let i = 0; i < data.length; i += 2) data[i] = 128;
      gl.texImage2D(gl.TEXTURE_2D, 0, persistent ? gl.RG8 : format, cols, rows, 0, format, gl.UNSIGNED_BYTE, data);
      gl.uniform4fv(grid, [1 / (cols * cell), 1 / (rows * cell), offset / (cols * cell), offset / (rows * cell)]);
    },
    update(pointer) {
      if (!surface.advance(pointer)) return;
      const { cols, rows, lift } = surface;
      // Split signed height into bytes for linear filtering on both WebGL versions.
      for (let i = 0; i < lift.length; i++) {
        const value = Math.min(65535, Math.max(0, Math.round(lift[i] * 128) + 32768));
        data[2 * i] = value >> 8;
        data[2 * i + 1] = value & 255;
      }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, cols, rows, format, gl.UNSIGNED_BYTE, data);
    },
    dispose() { gl.deleteTexture(texture); }
  };
}

function createWebGL(canvas) {
  // Keep the last frame visible after a resize when reduced motion stops drawing.
  const options = { antialias: false, depth: false, preserveDrawingBuffer: true };
  const gl = canvas.getContext("webgl2", options) || canvas.getContext("webgl", options);
  if (!gl) return null;
  const persistent = Boolean(gl.beginTransformFeedback);
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, persistent ? "#version 300 es\n" + source : source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  if (persistent) gl.transformFeedbackVaryings(program, ["response"], gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  gl.useProgram(program);
  const uniform = name => gl.getUniformLocation(program, name);
  const waves = uniform("waves[0]");
  const eye = uniform("eye");
  const cursor = uniform("cursor");
  const activePointer = uniform("activePointer");
  const dt = uniform("dt");
  const light = uniform("light");
  const water = waterTexture(gl, persistent);
  const waterGrid = uniform("waterGrid");
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const particle = gl.getAttribLocation(program, "particle");
  gl.enableVertexAttribArray(particle);
  gl.vertexAttribPointer(particle, 4, gl.FLOAT, false, 0, 0);
  gl.enable(gl.BLEND);

  // Ping-pong the displacement and brightness buffers on the GPU in the
  // same pass that draws the wave. No CPU simulation or pixel readback.
  const states = persistent ? [gl.createBuffer(), gl.createBuffer()] : [];
  const previous = gl.getAttribLocation(program, "previous");
  let responding = false;
  let read = 0;
  let count = 0;
  return {
    resize(points, scale, span) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      water.resize(canvas.clientWidth, canvas.clientHeight, waterGrid);
      gl.uniform2f(uniform("viewport"), canvas.clientWidth, canvas.clientHeight);
      gl.uniform1f(uniform("scale"), scale);
      gl.uniform1f(uniform("span"), span);
      if (count !== points.length / 4) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
        count = points.length / 4;
        for (const state of states) {
          gl.bindBuffer(gl.ARRAY_BUFFER, state);
          gl.bufferData(gl.ARRAY_BUFFER, count * 3 * Float32Array.BYTES_PER_ELEMENT, gl.DYNAMIC_COPY);
        }
      }
    },
    draw(pattern, x, y, isLight, pointer) {
      water.update(pointer);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform4fv(waves, pattern);
      gl.uniform2f(eye, x, y);
      gl.uniform4f(cursor, pointer.x, pointer.y, pointer.radius, pointer.strength);
      gl.uniform1f(activePointer, pointer.active ? 1 : 0);
      gl.uniform1f(dt, pointer.dt);
      gl.uniform1f(light, isLight ? 1 : 0);
      gl.blendFunc(gl.ONE, isLight ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE);
      // Write one last frame of zero offsets on release, then skip feedback
      // entirely until the next interaction.
      const update = persistent && (responding || pointer.strength > 0);
      if (update) {
        if (!responding) gl.enableVertexAttribArray(previous);
        gl.bindBuffer(gl.ARRAY_BUFFER, states[read]);
        gl.vertexAttribPointer(previous, 3, gl.FLOAT, false, 0, 0);
        gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, states[1 - read]);
        gl.beginTransformFeedback(gl.POINTS);
      }
      gl.drawArrays(gl.POINTS, 0, count);
      if (update) {
        gl.endTransformFeedback();
        gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
        read = 1 - read;
        responding = pointer.strength > 0;
        if (!responding) gl.disableVertexAttribArray(previous);
      }
    },
    dispose() {
      water.dispose();
      for (const state of states) gl.deleteBuffer(state);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    }
  };
}

// A still, layered point field for devices without hardware acceleration.
function drawFallback(canvas, points, span, scale, light, waves) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.globalCompositeOperation = light ? "source-over" : "lighter";
  ctx.fillStyle = light ? "#007586" : "#14d5ff";
  const phase = (layer, x, z) => {
    const i = layer * 4;
    return waves[i] * x + waves[i + 1] * z + waves[i + 2];
  };
  const amplitude = layer => waves[layer * 4 + 3];
  for (let i = 0; i < points.length; i += 4) {
    const x = points[i] * span;
    const z = points[i + 1];
    const depth = 0.59 / z;
    const bend = amplitude(4) * Math.sin(phase(4, x, z));
    const swell = Math.sin(phase(0, x, z) + bend);
    const fold = Math.sin(phase(1, x, z) + 1.18 * swell);
    const ripple = Math.sin(phase(2, x, z) + 1.5 * fold);
    const h = amplitude(0) * swell + amplitude(1) * fold + amplitude(2) * ripple
      + amplitude(3) * Math.sin(phase(3, x, z) + 2.7 * swell) + 0.008 * points[i + 2];
    const blur = Math.max(0, depth - 0.54, 0.36 - depth) * 12;
    ctx.globalAlpha = (0.45 + 2 * h) * points[i + 3] / (1 + blur * blur);
    ctx.beginPath();
    ctx.arc(width * (0.5 + 0.5 * points[i] / z), height * (0.04 + (0.59 - h) / z),
      (0.5 + 0.65 * points[i + 3] + blur) * scale, 0, Math.PI * 2);
    ctx.fill();
  }
}

export default function createWave(host) {
  const seed = Math.floor(Math.random() * 4294967296);
  const sample = createWavePattern();
  let pattern = sample(0);
  let canvas = document.createElement("canvas");
  let renderer = createWebGL(canvas);
  let points, scale, span, compact, lastTheme;
  function resize() {
    const { clientWidth: width, clientHeight: height } = host;
    if (compact !== (width <= 740)) {
      compact = width <= 740;
      points = generatePoints(compact, seed);
    }
    scale = Math.min(window.devicePixelRatio, 2, 2400 / width);
    span = compact ? 0.62 : 1;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    renderer?.resize(points, scale, span);
    lastTheme = undefined;
  }
  function draw(t, x, y, light, pointer) {
    if (!points) return;
    if (renderer) {
      pattern = sample(t);
      renderer.draw(pattern, x, y, light, pointer);
    } else if (lastTheme !== light) drawFallback(canvas, points, span, scale, light, pattern);
    lastTheme = light;
  }
  function fallback() {
    const light = lastTheme;
    canvas.removeEventListener("webglcontextlost", fallback);
    renderer?.dispose();
    renderer = null;
    canvas = document.createElement("canvas");
    host.replaceChildren(canvas);
    resize();
    draw(0, 0, 0, light);
  }
  if (!renderer) canvas = document.createElement("canvas");
  else canvas.addEventListener("webglcontextlost", fallback);
  host.appendChild(canvas);
  return {
    draw,
    resize,
    dispose() {
      canvas.removeEventListener("webglcontextlost", fallback);
      renderer?.dispose();
      canvas.remove();
    }
  };
}
