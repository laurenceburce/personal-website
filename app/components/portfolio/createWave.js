import createParticleFlow from "./particleFlow.mjs";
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
  in vec4 flow;
  in vec3 material;
  out vec4 tint;
#else
  attribute vec4 particle;
  attribute vec4 flow;
  attribute vec3 material;
  varying vec4 tint;
#endif
  uniform float scale, span, light, wake;
  uniform vec4 waves[6]; // x and z frequencies, phase, amplitude
  uniform vec2 viewport;
  uniform float scroll;
  uniform sampler2D water;
  uniform vec4 waterGrid;

  float waterHeight(vec2 surface) {
    if (wake == 0.0) return 0.0;
    vec2 uv = surface * waterGrid.xy + waterGrid.zw;
#if __VERSION__ >= 300
    vec2 packedHeight = texture(water, uv).rg;
#else
    vec2 packedHeight = texture2D(water, uv).ra;
#endif
    // The two channels interpolate together, retaining subpixel precision.
    return (dot(packedHeight, vec2(65280.0, 255.0)) - 32768.0) / 128.0;
  }

  float phase(vec4 wave, vec2 position) {
    return dot(wave.xy, position) + wave.z;
  }

  // Horizontal orbit, elevation and light all belong to the same parcel.
  vec4 surfaceAt(vec2 point) {
    float bend = waves[4].w * sin(phase(waves[4], point));
    float swellPhase = phase(waves[0], point) + bend;
    float swell = sin(swellPhase);
    float foldPhase = phase(waves[1], point) + 1.18 * swell;
    float fold = sin(foldPhase);
    float ripplePhase = phase(waves[2], point) + 1.5 * fold;
    float ripple = sin(ripplePhase);
    float height = waves[0].w * swell + waves[1].w * fold + waves[2].w * ripple
                 + waves[3].w * sin(phase(waves[3], point) + 2.7 * swell);
    // Gerstner displacement along each wave direction. The quarter-cycle
    // offset makes points roll forward at crests and spread out in troughs.
    vec2 orbit = 0.80 * waves[0].w * normalize(waves[0].xy) * cos(swellPhase)
               + 0.46 * waves[1].w * normalize(waves[1].xy) * cos(foldPhase)
               + 0.23 * waves[2].w * normalize(waves[2].xy) * cos(ripplePhase);
    float band = 0.5 + 0.5 * cos(phase(waves[5], point) + 1.2 * swell + 0.6 * fold);
    return vec4(orbit, height, band);
  }

  void main() {
    float depth = flow.y;
    float z = 0.59 / depth;
    float u = 2.0 * flow.x - 1.0;
    vec4 parcel = surfaceAt(vec2(u * z * span, z));
    if (material.z > 0.0) {
      // Carry the original surface shape through a push. Blend elevations,
      // never coordinates, as the parcel mixes into the surrounding water.
      parcel = mix(parcel, surfaceAt(material.xy), smoothstep(0.0, 1.0, material.z));
    }
    vec2 orbit = parcel.xy;
    float height = parcel.z + 0.008 * particle.z;
    float forward = z + orbit.y;
    u = (u * z + orbit.x / span) / forward;
    z = forward;
    // Sample in the undisturbed water, so the front travels across ridges
    // without chasing the particles it has already pushed up.
    vec2 surface = vec2(0.5 * u + 0.5, 0.04 + (0.59 + scroll - 0.38 * height) / z);
    float lift = waterHeight(surface * viewport);
    float limit = min(72.0, viewport.y * 0.17);
    lift *= limit * inversesqrt(limit * limit + lift * lift);
    float weight = smoothstep(0.19, 0.34, depth) * (1.0 - smoothstep(0.78, 1.08, depth));
    height += lift * z / viewport.y * weight;
    float v = 0.04 + (0.59 - height + scroll) / z;
    gl_Position = vec4(u, 1.0 - 2.0 * v, 0.0, 1.0);

    // A narrow focal plane keeps the central crests sharp. Spread the light
    // over a wider point sprite as it moves out of focus in either direction.
    float nearBlur = smoothstep(0.55, 1.03, depth);
    float farBlur = 1.0 - smoothstep(0.19, 0.37, depth);
    float blur = 22.0 * nearBlur + 5.5 * farBlur;
    float size = 1.9 + 2.0 * particle.w + 1.8 * depth;
    float front = smoothstep(3.0, 39.0, lift) * weight;
    float current = smoothstep(0.07, 0.75, length(flow.zw / viewport));
    float glow = current * (0.48 + 0.28 * particle.w) + 0.28 * front;
    gl_PointSize = (size + blur + 1.5 * glow) * scale;
    float crest = smoothstep(-0.10, 0.135, height);
    float spark = 0.18 + 0.82 * particle.w * particle.w;
    float band = parcel.w;
    float power = spark * (0.32 + 0.87 * crest) * (0.18 + waves[5].w * band * band);
    // Keep individual glints visible as the current carries them through troughs.
    power += 0.48 * current * spark * spark;
    power *= (1.0 - smoothstep(0.81, 1.11, depth)) / (1.0 + 0.095 * blur * blur);
    power *= (1.0 - 0.48 * farBlur) * smoothstep(0.19, 0.215, depth);
    power *= 1.0 - smoothstep(0.55, 0.58, abs(flow.x - 0.5));
    power *= 1.0 + 0.6 * glow + 0.85 * front;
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

function waterTexture(gl, webgl2) {
  const texture = gl.createTexture();
  const format = webgl2 ? gl.RG : gl.LUMINANCE_ALPHA;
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
      gl.texImage2D(gl.TEXTURE_2D, 0, webgl2 ? gl.RG8 : format, cols, rows, 0, format, gl.UNSIGNED_BYTE, data);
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

function createWebGL(canvas, currentSpeed) {
  // Keep the last frame visible after a resize when reduced motion stops drawing.
  const options = { antialias: false, depth: false, preserveDrawingBuffer: true };
  const gl = canvas.getContext("webgl2", options) || canvas.getContext("webgl", options);
  if (!gl) return null;
  const webgl2 = Boolean(gl.beginTransformFeedback);
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, webgl2 ? "#version 300 es\n" + source : source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  gl.useProgram(program);
  const uniform = name => gl.getUniformLocation(program, name);
  const waves = uniform("waves[0]");
  const scroll = uniform("scroll");
  const wake = uniform("wake");
  const light = uniform("light");
  const water = waterTexture(gl, webgl2);
  const waterGrid = uniform("waterGrid");
  function attribute(name, size) {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const location = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
    return buffer;
  }
  const buffer = attribute("particle", 4);
  const flowBuffer = attribute("flow", 4);
  const materialBuffer = attribute("material", 3);
  gl.enable(gl.BLEND);
  let current;
  let width, height;
  return {
    resize(points, scale, span) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      water.resize(width, height, waterGrid);
      gl.uniform2f(uniform("viewport"), width, height);
      gl.uniform1f(uniform("scale"), scale);
      gl.uniform1f(uniform("span"), span);
      if (current?.state.length !== points.length) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
        current = createParticleFlow(points, currentSpeed, span);
        gl.bindBuffer(gl.ARRAY_BUFFER, flowBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, current.state, gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, materialBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, current.material, gl.DYNAMIC_DRAW);
      }
    },
    draw(pattern, offset, isLight, pointer) {
      water.update(pointer);
      if (current.advance(pointer, width, height, offset)) {
        gl.bindBuffer(gl.ARRAY_BUFFER, flowBuffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, current.state);
        if (current.materialChanged) {
          gl.bindBuffer(gl.ARRAY_BUFFER, materialBuffer);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, current.material);
        }
      }
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform4fv(waves, pattern);
      gl.uniform1f(scroll, offset);
      gl.uniform1f(wake, pointer.strength);
      gl.uniform1f(light, isLight ? 1 : 0);
      gl.blendFunc(gl.ONE, isLight ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE);
      gl.drawArrays(gl.POINTS, 0, current.state.length / 4);
    },
    dispose() {
      water.dispose();
      gl.deleteBuffer(materialBuffer);
      gl.deleteBuffer(flowBuffer);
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
  let renderer = createWebGL(canvas, sample.current);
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
  function draw(t, offset, light, pointer) {
    if (!points) return;
    if (renderer) {
      pattern = sample(t);
      renderer.draw(pattern, offset, light, pointer);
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
    draw(0, 0, light);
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
