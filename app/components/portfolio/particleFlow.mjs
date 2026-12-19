// Move points across the water itself. Drag acts only on velocity, so a point
// stays where the current carried it even when the wake has completely faded.
const DRAG = 1.8;

// Wrap within the overscan used by generatePoints, out of view at the edges.
function wrap(value, start, size) {
  return value - size * Math.floor((value - start) / size);
}

export default function createParticleFlow(points) {
  // Surface coordinates (horizontal fraction, depth), then velocity in CSS px/s.
  const state = new Float32Array(points.length);
  for (let i = 0; i < points.length; i += 4) {
    state[i] = 0.5 + 0.5 * points[i] / points[i + 1];
    state[i + 1] = 0.59 / points[i + 1];
  }
  let moving = false;

  function advance(pointer, width, height, scroll = 0) {
    const { dt, dx, dy, x, y, radius } = pointer;
    const distance = Math.hypot(dx, dy);
    if (!dt || (!distance && !moving)) return false;

    const decay = Math.exp(-DRAG * dt);
    const travel = (1 - decay) / DRAG;
    const reachSq = (radius * 0.62) ** 2;
    // Saturate at high speeds so a fast flick still leaves a coherent crest.
    const speed = (radius > 165 ? 620 : 500) / (distance + 420 * dt);
    const invLengthSq = distance ? 1 / (distance * distance) : 0;
    moving = false;
    for (let i = 0; i < state.length; i += 4) {
      const u = state[i], depth = state[i + 1];
      let vx = state[i + 2], vy = state[i + 3];
      if (distance) {
        // Closest point on the swept segment, including between fast mouse events.
        const px = u * width - x;
        const py = (0.04 + depth * (1 + scroll / 0.59)) * height - y;
        const t = Math.max(0, Math.min(1, -(px * dx + py * dy) * invLengthSq));
        const r2 = (px + t * dx) ** 2 + (py + t * dy) ** 2;
        if (r2 < reachSq) {
          // Keep some fine points in the underlying swell between strokes.
          const mobility = Math.max(0, points[i + 2] + 0.16) * 1.5;
          const weight = (1 - r2 / reachSq) ** 2;
          const coupling = 1 - Math.exp(-distance * weight * mobility / 34);
          vx += (dx * speed * mobility - vx) * coupling;
          vy += (dy * speed * mobility - vy) * coupling;
        }
      }
      if (!vx && !vy) continue;
      state[i] = wrap(u + vx * travel / width, -0.08, 1.16);
      state[i + 1] = wrap(depth + vy * travel / height, 0.19, 0.92);
      const coasting = vx * vx + vy * vy > 0.25;
      state[i + 2] = coasting ? vx * decay : 0;
      state[i + 3] = coasting ? vy * decay : 0;
      moving ||= coasting;
    }
    return true;
  }

  return { state, advance };
}
