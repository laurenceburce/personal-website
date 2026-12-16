// All points live on a surface in camera space. The same seeds are used for
// both themes, reduced motion and the Canvas 2D fallback.
function generatePoints(compact) {
  const rows = compact ? 96 : 144;
  const columns = compact ? 228 : 512;
  const points = new Float32Array(rows * columns * 4);
  let seed = 713;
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
  attribute vec4 particle;
  uniform float time, scale, span, light;
  uniform vec2 eye;
  uniform vec2 viewport;
  uniform vec4 cursor;
  varying vec4 tint;

  void main() {
    float z = particle.y;
    float x = particle.x * span;
    float drift = x + 0.10 * time;
    float swell = sin(3.8 * drift + 3.0 * z + 0.48 * sin(3.9 * z - time * 0.43));
    float fold = sin(6.8 * x - 5.3 * z + 0.61 * time + 1.18 * swell);
    float ripple = sin(11.0 * drift + 11.0 * z + 1.5 * fold);
    float height = 0.072 * swell + 0.045 * fold + 0.022 * ripple
                 + 0.008 * sin(23.0 * x - 19.0 * z + time + 2.7 * swell)
                 + 0.008 * particle.z;
    float depth = 0.59 / z;
    float u = (particle.x - eye.x) / z;
    float v = 0.04 + (0.59 - height + eye.y) / z;
    // Measure after projection so the disturbance stays circular in screen
    // space and follows the pointer even on the far side of a ridge.
    vec2 position = vec2(0.5 * u + 0.5, v);
    vec2 delta = (position * viewport - cursor.xy) / cursor.z;
    float distanceToCursor = length(delta);
    float influence = cursor.w * (1.0 - smoothstep(0.12, 1.0, distanceToCursor));
    float pulse = sin(14.0 * distanceToCursor - time * 3.6);
    vec2 push = delta * (0.75 * exp(-6.0 * dot(delta, delta)) + 0.065 * pulse);
    push.y += 0.074 * pulse - 0.046;
    position += push * influence * cursor.z / viewport;
    gl_Position = vec4(position.x * 2.0 - 1.0, 1.0 - 2.0 * position.y, 0.0, 1.0);

    // A narrow focal plane keeps the central crests sharp. Spread the light
    // over a wider point sprite as it moves out of focus in either direction.
    float nearBlur = smoothstep(0.55, 1.03, depth);
    float farBlur = 1.0 - smoothstep(0.19, 0.37, depth);
    float blur = 22.0 * nearBlur + 5.5 * farBlur;
    float size = 1.9 + 2.0 * particle.w + 1.8 * depth;
    gl_PointSize = (size + blur) * scale;
    float crest = smoothstep(-0.10, 0.135, height);
    float spark = 0.18 + 0.82 * particle.w * particle.w;
    float band = 0.5 + 0.5 * cos(73.0 * z + 1.2 * swell + 0.6 * fold - 0.65 * time);
    float power = spark * (0.32 + 0.87 * crest) * (0.18 + 1.7 * band * band);
    power *= (1.0 - smoothstep(0.81, 1.11, depth)) / (1.0 + 0.095 * blur * blur);
    power *= 1.0 - 0.48 * farBlur;
    power *= 1.0 + influence * (1.15 - 0.8 * pulse);
    vec3 cyan = mix(vec3(0.025, 0.38, 0.82), vec3(0.14, 0.98, 1.0), crest);
    vec3 teal = mix(vec3(0.06, 0.33, 0.60), vec3(0.0, 0.60, 0.65), crest);
    tint = vec4(mix(cyan, teal, light), power);
  }
`;

const fragmentSource = `
  precision mediump float;
  varying vec4 tint;
  void main() {
    vec2 d = gl_PointCoord * 2.0 - 1.0;
    float r = dot(d, d);
    float alpha = tint.a * (exp(-4.8 * r) + 0.08 * max(0.0, 1.0 - r));
    gl_FragColor = vec4(tint.rgb * alpha, alpha);
  }
`;

function createWebGL(canvas) {
  // Keep the last frame visible after a resize when reduced motion stops drawing.
  const gl = canvas.getContext("webgl", {
    antialias: false, depth: false, preserveDrawingBuffer: true
  });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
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
  const time = uniform("time");
  const eye = uniform("eye");
  const cursor = uniform("cursor");
  const light = uniform("light");
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const particle = gl.getAttribLocation(program, "particle");
  gl.enableVertexAttribArray(particle);
  gl.vertexAttribPointer(particle, 4, gl.FLOAT, false, 0, 0);
  gl.enable(gl.BLEND);

  let count = 0;
  return {
    resize(points, scale, span) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uniform("viewport"), canvas.clientWidth, canvas.clientHeight);
      gl.uniform1f(uniform("scale"), scale);
      gl.uniform1f(uniform("span"), span);
      if (count !== points.length / 4) {
        gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
        count = points.length / 4;
      }
    },
    draw(t, x, y, isLight, pointer) {
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(time, t);
      gl.uniform2f(eye, x, y);
      gl.uniform4f(cursor, pointer.x, pointer.y, pointer.radius, pointer.strength);
      gl.uniform1f(light, isLight ? 1 : 0);
      gl.blendFunc(gl.ONE, isLight ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE);
      gl.drawArrays(gl.POINTS, 0, count);
    },
    dispose() {
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    }
  };
}

// A still, layered point field for devices without hardware acceleration.
function drawFallback(canvas, points, span, scale, light) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.globalCompositeOperation = light ? "source-over" : "lighter";
  ctx.fillStyle = light ? "#007586" : "#14d5ff";
  for (let i = 0; i < points.length; i += 4) {
    const x = points[i] * span;
    const z = points[i + 1];
    const depth = 0.59 / z;
    const h = 0.11 * Math.sin(3.8 * x + 3 * z) + 0.06 * Math.sin(6.8 * x - 5.3 * z)
      + 0.025 * Math.sin(11 * x + 11 * z) + 0.012 * points[i + 2];
    const blur = Math.max(0, depth - 0.54, 0.36 - depth) * 12;
    ctx.globalAlpha = (0.45 + 2 * h) * points[i + 3] / (1 + blur * blur);
    ctx.beginPath();
    ctx.arc(width * (0.5 + 0.5 * points[i] / z), height * (0.04 + (0.59 - h) / z),
      (0.5 + 0.65 * points[i + 3] + blur) * scale, 0, Math.PI * 2);
    ctx.fill();
  }
}

export default function createWave(host) {
  let canvas = document.createElement("canvas");
  let renderer = createWebGL(canvas);
  let points, scale, span, compact, lastTheme;
  function resize() {
    const { clientWidth: width, clientHeight: height } = host;
    if (compact !== (width <= 740)) {
      compact = width <= 740;
      points = generatePoints(compact);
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
    if (renderer) renderer.draw(t, x, y, light, pointer);
    else if (lastTheme !== light) drawFallback(canvas, points, span, scale, light);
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
