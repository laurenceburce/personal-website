// Surface currents travel farther across the view than into the foreshortened
// depth axis. Drag slows a pushed particle without pulling it back to its row.
const HORIZONTAL_DRAG = 1.05;
const DEPTH_DRAG = 1.8;

function wrap(value, start, size) {
  return value - size * Math.floor((value - start) / size);
}

export default function createParticleFlow(points, direction = 0) {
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
    if (!dt || !width || !height || (!direction && !distance && !moving)) return false;

    const decayX = Math.exp(-HORIZONTAL_DRAG * dt);
    const decayY = Math.exp(-DEPTH_DRAG * dt);
    const travelX = (1 - decayX) / HORIZONTAL_DRAG;
    const travelY = (1 - decayY) / DEPTH_DRAG;
    const reachSq = (radius * 0.62) ** 2;
    const pressed = radius > 165;
    // Use the speed of the stroke, with a viewport-relative limit for flicks.
    const speed = Math.min(1 / dt, width * 1.5 / Math.max(1, distance));
    const pushX = dx * speed * (pressed ? 1.16 : 1);
    const pushY = dy * (pressed ? 620 : 500) / (distance + 420 * dt);
    const invLengthSq = distance ? 1 / (distance * distance) : 0;
    moving = false;
    for (let i = 0; i < state.length; i += 4) {
      const u = state[i], depth = state[i + 1];
      const oldX = state[i + 2], oldY = state[i + 3];
      let vx = oldX, vy = oldY;
      // The scatter above the mean surface catches the direct push. Water
      // underneath still rolls with the swell and carries the pressure wave.
      if (distance && points[i + 2] >= 0) {
        // Sample short strokes at mid-step and sweep the full path on fast flicks.
        const px = u * width - x + oldX * dt * 0.5;
        const py = (0.04 + depth * (1 + scroll / 0.59)) * height - y + oldY * dt * 0.5;
        const t = distance < 0.25 * radius ? 0.5 : Math.max(0, Math.min(1, -(px * dx + py * dy) * invLengthSq));
        const r2 = (px + t * dx) ** 2 + (py + t * dy) ** 2;
        if (r2 < reachSq) {
          const mobility = 0.62 + 0.76 * points[i + 2];
          const weight = (1 - r2 / reachSq) ** 2;
          const coupling = 1 - Math.exp(-distance * weight * mobility / 24);
          vx += (pushX * mobility - vx) * coupling;
          vy += (pushY * mobility - vy) * coupling;
        }
      }

      // Nearer water travels faster in projection. Keep drifting in the last
      // pushed direction, even if it runs against the prevailing current.
      const drift = direction ? (Math.sign(vx) || direction) * width * (0.012 + 0.043 * depth) : 0;
      if (!vx) vx = drift;
      // Apply the impulse at mid-step, including the distance already
      // travelled before the pointer reached this particle.
      const nextU = u + (drift * dt + ((oldX + vx) * 0.5 - drift) * travelX) / width;
      state[i] = wrap(nextU, -0.08, 1.16);
      state[i + 1] = wrap(depth + (oldY + vy) * 0.5 * travelY / height, 0.19, 0.92);
      // Preserve momentum across the hidden margin so water can flow back
      // in upstream without accumulating at either edge.
      const coasting = (vx - drift) ** 2 + vy * vy > 6.25;
      state[i + 2] = coasting ? drift + (vx - drift) * decayX : drift;
      state[i + 3] = coasting ? vy * decayY : 0;
      moving ||= coasting;
    }
    return true;
  }

  return { state, advance };
}
