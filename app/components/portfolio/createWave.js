import { particleLayout } from "./particleLayout.mjs";
import createParticleFlow from "./particleFlow.mjs";
import createWaterSurface from "./waterSurface.mjs";
import createWavePattern from "./wavePattern.mjs";

const SPLASH_SECONDS = 0.64;
const SPLASH_POINTS = 96;

// Reuse this visit's scatter when switching between compact and wide layouts.
function generatePoints({ rows, columns }, seed) {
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
      points[p++] = z * (1 + (random() - 0.5) * 0.016);
      points[p++] = random() - 0.5;
      points[p++] = random();
    }
  }
  // A partial draw must still cover the whole water, including the foreground.
  for (let i = points.length - 4; i > 0; i -= 4) {
    const j = Math.floor(random() * (i / 4 + 1)) * 4;
    for (let k = 0; k < 4; k++) {
      const tmp = points[i + k];
      points[i + k] = points[j + k];
      points[j + k] = tmp;
    }
  }
  return points;
}

const vertexSource = `
#if __VERSION__ >= 300
  in vec4 particle;
  in vec4 flow;
  in vec4 surface;
  in float tapLift;
  out vec4 tint;
#else
  attribute vec4 particle;
  attribute vec4 flow;
  attribute vec4 surface;
  attribute float tapLift;
  varying vec4 tint;
#endif
  uniform float scale, span, light, heightScale, layers;
  uniform vec4 waves[6]; // x and z frequencies, phase, amplitude
  uniform vec2 viewport;
  uniform vec3 scatter; // parcel spacing and sample index
  uniform vec3 pick; // normalized tap and half-width of the sample area
  uniform vec4 splash; // normalized impact point, age in seconds, initial angle
  uniform float scroll;

  // Each corner of a triangular lattice contributes a local, slowly turning
  // slope. Compact support lets neighbouring peaks split and merge as they
  // travel. The first two components are the analytic slope, the last is lift.
  vec3 slope(vec2 cell, vec2 delta, float turn) {
    vec3 hash = fract(vec3(cell.xyx) * vec3(0.1031, 0.1030, 0.0973));
    hash += dot(hash, hash.yzx + 33.33);
    vec2 seed = fract((hash.xx + hash.yz) * hash.zy);
    float angle = 6.283185 * seed.x + turn * (2.0 * seed.y - 1.0);
    vec2 g = vec2(cos(angle), sin(angle));
    float w = max(0.5 - dot(delta, delta), 0.0);
    float h = dot(g, delta);
    return 130.0 * w * w * w * vec3((w * g - 8.0 * delta * h) * 0.13, w * h);
  }

  vec3 swell(vec4 wave, vec2 point, float turn) {
    vec2 p = 0.19 * (wave.xy * point + vec2(wave.z, 0.0));
    vec2 cell = floor(p + (p.x + p.y) * 0.3660254);
    vec2 delta = p - cell + (cell.x + cell.y) * 0.2113249;
    vec2 middle = delta.x > delta.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    vec3 sampleWave = slope(cell, delta, turn)
                    + slope(cell + middle, delta - middle + 0.2113249, turn)
                    + slope(cell + 1.0, delta - 0.5773503, turn);
    sampleWave.xy *= sign(wave.xy);
    return sampleWave * wave.w;
  }

  void main() {
    if (splash.w > 0.0) {
      // Only airborne spray leaves the surface. The ripple is carried
      // by the same parcels as the swell below.
      float seed = particle.z + 0.5;
      float grain = fract(particle.x * 73.17 + splash.w);
      float angle = splash.w + 6.283185 * particle.w;
      vec2 direction = vec2(cos(angle), 0.38 * sin(angle));
      float age = max(0.0, splash.z - 0.05 * grain);
      float flight = mix(0.26, ${SPLASH_SECONDS} - 0.05, seed);
      float speed = (195.0 - 108.0 * seed) * (0.66 + 0.7 * fract(particle.y * 53.31 + splash.w));
      vec2 offset = direction * (3.0 + 4.0 * grain + 0.62 * age * speed);
      offset.y -= 515.0 * age * (flight - age);
      gl_PointSize = (4.8 + 4.6 * grain * grain) * scale;
      float alpha = smoothstep(0.0, 0.055, age) * (1.0 - smoothstep(0.72 * flight, flight, age));
      vec2 position = splash.xy + offset / viewport;
      gl_Position = vec4(position * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
      vec3 color = mix(vec3(0.52, 0.99, 1.0), vec3(0.0, 0.40, 0.52), light);
      tint = vec4(color, alpha);
      return;
    }
    vec2 position = flow.xy;
    vec2 grain = particle.zw;
    if (scatter.z > 0.0) {
      // Stable offsets and glints for each additional sample of this parcel.
      vec4 seed = fract(grain.xyxy * vec4(71.29, 63.15, 93.73, 45.91)
                      + scatter.z * vec4(0.19, 0.43, 0.63, 0.87));
      seed = fract((seed + dot(seed, seed.wxyz + 17.43)) * seed.zwxy);
      position += (seed.xy - 0.5) * scatter.xy;
      grain = seed.zw - vec2(0.5, 0.0);
    }
    float depth = position.y;
    float z = 0.59 / depth;
    float u = 2.0 * position.x - 1.0;
    // The offset belongs to this particle. Reconstruct its material point
    // before evaluating the swell, so passing through a crest can't stamp
    // that same ridge and its highlights onto a new set of particles.
    vec2 shift = surface.xy / viewport;
    // A tall view looks farther across the water. Sample more depth about
    // the centre row while keeping the horizontal current and tap pick aligned.
    float sourceDepth = clamp(depth - shift.y, 0.19, 1.11);
    float sourceZ = 0.59 / sourceDepth;
    vec2 point = vec2((u - 2.0 * shift.x) * span * sourceZ, sourceZ + layers * (0.48 - sourceDepth));
    float turn = waves[4].z;
    // Where a stroke forms a new crest, the shared elevation takes over
    // from the ambient swell, including its orbit and reflected light.
    float waterHeight = viewport.y * heightScale;
    float front = smoothstep(0.01, 0.10, abs(surface.z) / waterHeight);
    float broken = 1.0 - (1.0 - front) * exp(-surface.w - 0.012 * length(surface.xy));
    vec3 mainWave = swell(waves[0], point, turn);
    vec3 fold = swell(waves[1], point + mainWave.xy, turn * 1.6);
    // As a crest breaks, release its orbital motion and let short waves
    // cross the displaced water independently of the original swell.
    vec2 water = vec2(u * span * z, z + layers * (0.48 - depth));
    vec3 ripple = swell(waves[2], water + (1.0 - broken) * fold.xy, turn * 2.3);
    ripple *= 1.0 - 0.75 * front;
    vec3 detail = swell(waves[3], water, turn * 3.1);
    vec2 orbit = (0.7 * mainWave.xy + 0.42 * fold.xy) * (1.0 - 0.96 * broken)
               + 0.24 * ripple.xy;
    float height = (mainWave.z + fold.z) * (1.0 - 0.94 * broken)
                 + ripple.z + detail.z + 0.014 * grain.x;
    u = (u * z + orbit.x / span) / (z + orbit.y);
    z += orbit.y * heightScale;
    float lift = surface.z;
    float limit = waterHeight * 0.20;
    lift *= limit * inversesqrt(limit * limit + lift * lift);
    float weight = smoothstep(0.19, 0.34, depth) * (1.0 - smoothstep(0.78, 1.08, depth));
    // A tap rides the local crest and its orbit, without breaking it.
    float elevation = height * heightScale + (lift * weight + tapLift) * z / viewport.y;
    float v = 0.04 + (0.59 - elevation + scroll) / z;
    gl_Position = vec4(u, 1.0 - 2.0 * v, 0.0, 1.0);

    // A narrow focal plane keeps the central crests sharp. Spread the light
    // over a wider point sprite as it moves out of focus in either direction.
    float nearBlur = smoothstep(0.55, 1.03, depth);
    float farBlur = 1.0 - smoothstep(0.19, 0.37, depth);
    // Keep the near water in focus across the longer portrait foreground.
    float portrait = smoothstep(0.0, 0.70, 1.0 - heightScale);
    float blur = mix(22.0, 6.0, portrait) * nearBlur + mix(5.5, 3.5, portrait) * farBlur;
    float size = 1.9 + 2.0 * grain.y + 1.8 * depth;
    front = smoothstep(0.015, 0.12, lift / waterHeight) * weight;
    float current = smoothstep(0.07, 0.75, length(flow.zw / viewport));
    float foam = smoothstep(0.5, 8.0, tapLift);
    float glow = 0.16 * current + 0.24 * front + 1.1 * foam;
    gl_PointSize = (size + blur + glow) * scale;
    float crest = smoothstep(-0.10, 0.135, height);
    float spark = 0.18 + 0.82 * grain.y * grain.y;
    // Break up reflected light with the local slopes and small-scale chop.
    float chop = swell(waves[5], water + ripple.xy, turn * 4.0).z;
    float glint = smoothstep(-0.95, 0.85, (1.0 - 0.96 * broken) * (7.0 * mainWave.y + 10.0 * fold.y)
                           + 16.0 * ripple.y + 31.0 * detail.y + 0.65 * chop);
    float power = spark * (0.35 + 0.9 * crest) * (0.28 + 1.68 * glint * glint);
    // Keep individual glints visible as the current carries them through troughs.
    power += (0.12 * current + 0.13 * front) * spark;
    power += foam * spark * (0.45 + 0.7 * glint);
    power *= 1.0 + portrait * smoothstep(0.35, 0.83, depth);
    power *= (1.0 - smoothstep(0.81, 1.11, depth)) / (1.0 + 0.095 * blur * blur);
    power *= (1.0 - 0.48 * farBlur) * smoothstep(0.19, 0.215, depth);
    power *= 1.0 - smoothstep(0.55, 0.58, abs(flow.x - 0.5));
    power *= 1.0 + 0.5 * glow + 0.20 * front;
    vec3 cyan = mix(vec3(0.025, 0.38, 0.82), vec3(0.14, 0.98, 1.0), crest);
    vec3 teal = mix(vec3(0.06, 0.33, 0.60), vec3(0.0, 0.60, 0.65), crest);
    tint = vec4(mix(cyan, teal, light), power);
    if (pick.z > 0.0) {
      vec2 delta = vec2(0.5 + 0.5 * u, v) - pick.xy;
      gl_Position = vec4(delta * viewport / pick.z, 0.0, 1.0);
      gl_PointSize = 1.0;
      tint = vec4(position.x, depth / 1.11, power, -1.0);
    }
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
    if (tint.a < 0.0) {
      color = vec4(tint.rgb, 1.0);
      return;
    }
    vec2 d = gl_PointCoord * 2.0 - 1.0;
    float r = dot(d, d);
    float alpha = tint.a * (exp(-4.8 * r) + 0.08 * max(0.0, 1.0 - r));
    color = vec4(tint.rgb * alpha, alpha);
  }
`;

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
  const light = uniform("light");
  const scatter = uniform("scatter");
  const splash = uniform("splash");
  const pick = uniform("pick");
  const splashes = [];
  let water;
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
  const surfaceBuffer = attribute("surface", 4);
  const rippleBuffer = attribute("tapLift", 1);
  let current;
  let width, height, layout;

  // A screen point can cover several overlapping crests. Once per tap,
  // render a small patch with parcel coordinates in place of colour and
  // choose the closest visible glint. The normal draw clears this pass.
  const half = 12, patch = 2 * half + 1;
  const pixels = new Uint8Array(patch * patch * 4);
  function impact(tap, offset) {
    gl.disable(gl.BLEND);
    gl.viewport(0, 0, patch, patch);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform3f(pick, tap.x, tap.y, patch / 2);
    gl.uniform3f(scatter, 0, 0, 0);
    gl.drawArrays(gl.POINTS, 0, current.state.length / 4);
    gl.readPixels(0, 0, patch, patch, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.enable(gl.BLEND);
    gl.uniform3f(pick, 0, 0, 0);
    gl.viewport(0, 0, canvas.width, canvas.height);

    let u = tap.x, depth = (tap.y - 0.04) / (1 + offset / 0.59);
    let best = Infinity;
    for (let i = 0; i < pixels.length; i += 4) {
      if (!pixels[i + 2]) continue;
      const dx = (i / 4) % patch - half, dy = Math.floor(i / 4 / patch) - half;
      const score = dx * dx + dy * dy - 16 * pixels[i + 2] / 255;
      if (score >= best) continue;
      best = score;
      u = pixels[i] / 255;
      depth = 1.11 * pixels[i + 1] / 255;
    }
    water.splash(u, Math.max(0.19, Math.min(1.11, depth)));
  }
  gl.enable(gl.BLEND);
  return {
    resize(points, scale, span, nextLayout) {
      layout = nextLayout;
      gl.viewport(0, 0, canvas.width, canvas.height);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      if (width && height && (water?.width !== width || water.height !== height)) {
        water = createWaterSurface(width, height, currentSpeed, span, water);
      }
      gl.uniform2f(uniform("viewport"), width, height);
      gl.uniform1f(uniform("scale"), scale * layout.size);
      gl.uniform1f(uniform("span"), span);
      gl.uniform1f(uniform("heightScale"), layout.heightScale);
      gl.uniform1f(uniform("layers"), layout.layers);
      if (current?.state.length !== points.length) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
        current = createParticleFlow(points, currentSpeed, span);
        gl.bindBuffer(gl.ARRAY_BUFFER, flowBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, current.state, gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, surfaceBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, current.surface, gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, rippleBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, current.ripple, gl.DYNAMIC_DRAW);
      }
    },
    splash(x, y) {
      splashes.push({ x, y, age: 0, angle: 1 + Math.random() * 2 * Math.PI });
    },
    draw(pattern, offset, isLight, pointer) {
      if (!width || !height) return;
      gl.uniform4fv(waves, pattern);
      gl.uniform1f(scroll, offset);
      for (const tap of splashes) {
        if (tap.age === 0 && pointer.dt) impact(tap, offset);
      }
      water.advance(pointer, offset);
      if (current.advance(pointer, width, height, offset, water)) {
        gl.bindBuffer(gl.ARRAY_BUFFER, flowBuffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, current.state);
        if (current.surfaceChanged) {
          gl.bindBuffer(gl.ARRAY_BUFFER, surfaceBuffer);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, current.surface);
        }
        if (current.rippleChanged) {
          gl.bindBuffer(gl.ARRAY_BUFFER, rippleBuffer);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, current.ripple);
        }
      }
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(light, isLight ? 1 : 0);
      gl.blendFunc(gl.ONE, isLight ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE);
      const parcels = current.state.length / 4;
      for (let start = 0; start < layout.count; start += parcels) {
        gl.uniform3f(scatter, 1.16 / layout.columns, 0.92 / layout.rows, start / parcels);
        gl.drawArrays(gl.POINTS, 0, Math.min(parcels, layout.count - start));
      }
      if (splashes.length) {
        for (let i = splashes.length - 1; i >= 0; i--) {
          const tap = splashes[i];
          gl.uniform4f(splash, tap.x, tap.y, tap.age, tap.angle);
          gl.drawArrays(gl.POINTS, 0, SPLASH_POINTS);
          tap.age += pointer.dt;
          if (tap.age >= SPLASH_SECONDS) splashes.splice(i, 1);
        }
        gl.uniform4f(splash, 0, 0, 0, 0);
      }
    },
    dispose() {
      gl.deleteBuffer(rippleBuffer);
      gl.deleteBuffer(surfaceBuffer);
      gl.deleteBuffer(flowBuffer);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    }
  };
}

// A still, layered point field for devices without hardware acceleration.
function drawFallback(canvas, points, span, scale, light, waves, layout) {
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
    const distance = points[i + 1];
    const depth = 0.59 / distance;
    const z = distance + layout.layers * (0.48 - depth);
    const bend = amplitude(4) * Math.sin(phase(4, x, z));
    const swell = Math.sin(phase(0, x, z) + bend);
    const fold = Math.sin(phase(1, x, z) + 1.18 * swell);
    const ripple = Math.sin(phase(2, x, z) + 1.5 * fold);
    const h = amplitude(0) * swell + amplitude(1) * fold + amplitude(2) * ripple
      + amplitude(3) * Math.sin(phase(3, x, z) + 2.7 * swell) + 0.008 * points[i + 2];
    const blur = Math.max(0, depth - 0.54, 0.36 - depth) * 12;
    ctx.globalAlpha = (0.45 + 2 * h) * points[i + 3] / (1 + blur * blur);
    ctx.beginPath();
    ctx.arc(width * (0.5 + 0.5 * points[i] / distance), height * (0.04 + (0.59 - h * layout.heightScale) / distance),
      (0.5 + 0.65 * points[i + 3] + blur) * scale, 0, Math.PI * 2);
    ctx.fill();
  }
}

export default function createWave(inline) {
  let host = inline;
  const seed = Math.floor(Math.random() * 4294967296);
  const sample = createWavePattern();
  let pattern = sample(0);
  let canvas = document.createElement("canvas");
  let renderer = createWebGL(canvas, sample.current);
  let points, scale, span, compact, layout, lastTheme;
  function resize() {
    const { clientWidth: width, clientHeight: height } = host;
    const small = width <= 740;
    layout = particleLayout(width, height, small, host !== inline);
    if (compact !== small) {
      compact = small;
      points = generatePoints(layout, seed);
    }
    scale = Math.min(window.devicePixelRatio, 2, 2400 / width);
    span = compact ? 0.62 : 1;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    renderer?.resize(points, scale, span, layout);
    lastTheme = undefined;
  }
  function draw(t, offset, light, pointer) {
    if (!points) return;
    if (renderer) {
      pattern = sample(t);
      renderer.draw(pattern, offset, light, pointer);
    } else if (lastTheme !== light) {
      const coverage = Math.sqrt(layout.count / (points.length / 4));
      drawFallback(canvas, points, span, scale * layout.size * coverage, light, pattern, layout);
    }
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
  else {
    canvas.className = "wave-surface";
    canvas.addEventListener("webglcontextlost", fallback);
  }
  host.appendChild(canvas);
  return {
    draw,
    resize,
    attach(container) {
      host = container;
      host.appendChild(canvas);
    },
    splash(x, y) { renderer?.splash(x, y); },
    dispose() {
      canvas.removeEventListener("webglcontextlost", fallback);
      renderer?.dispose();
      canvas.remove();
    }
  };
}
