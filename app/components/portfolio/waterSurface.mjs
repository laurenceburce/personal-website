// Linear shallow water on a staggered grid. Heights live at cell centres,
// velocities on the right and bottom faces. Distances are in CSS pixels.
const STEP = 1 / 60;
const BORDER = 12;

function interpolate(values, i, cols, x, y) {
  const a = values[i] + x * (values[i + 1] - values[i]);
  const b = values[i + cols] + x * (values[i + cols + 1] - values[i + cols]);
  return a + y * (b - a);
}

export default function createWaterSurface(width, height, current = 0, span = 1) {
  const cell = Math.max(8, width / 148, height / 84);
  const cols = Math.ceil(width / cell) + 2 * BORDER + 1;
  const rows = Math.ceil(height / cell) + 2 * BORDER + 1;
  const field = () => new Float32Array(cols * rows);
  const lift = field(), vx = field(), vy = field(), damping = field();
  const centreX = field(), centreY = field();
  let shiftX = field(), shiftY = field(), nextX = field(), nextY = field();
  // Keep the Courant number below 1/sqrt(2) in two dimensions.
  const speed = Math.min(0.60 * cell / STEP, Math.max(235, width * 0.32));
  const depth = Math.min(116, height * 0.24);
  const pressure = speed * speed / depth * STEP / cell;
  const continuity = depth * STEP / cell;
  const spread = Math.min(72, Math.max(38, width * 0.048));
  const drift = width * current / (2 * 0.59 * span);
  const mix = Math.exp(-0.34 * STEP);
  let pendingX = 0, pendingY = 0, remainder = 0, active = false;

  // Absorb outgoing waves beyond the edges of the canvas.
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const edge = Math.min(i, j, cols - 1 - i, rows - 1 - j);
      const absorb = Math.max(0, 1 - edge / BORDER);
      damping[j * cols + i] = Math.exp(-(0.56 + 40 * absorb ** 2) * STEP);
    }
  }

  function push(x, y, dx, dy, pressed, samples) {
    const distance = Math.hypot(dx, dy);
    const scale = spread * (pressed ? 1.35 : 1);
    const cx = BORDER + x / cell, cy = BORDER + y / cell;
    const radius = 2.6 * scale / cell;
    const force = (pressed ? 1.55 : 1.28) * speed / (distance + speed * STEP);
    const x0 = Math.max(1, Math.floor(cx - radius)), x1 = Math.min(cols - 2, cx + radius);
    const y0 = Math.max(1, Math.floor(cy - radius)), y1 = Math.min(rows - 2, cy + radius);
    for (let j = y0; j <= y1; j++) {
      const v = (j - cy) * cell / scale;
      for (let i = x0; i <= x1; i++) {
        const u = (i - cx) * cell / scale;
        const face = 0.5 * cell / scale;
        const wx = Math.exp(-(u + face) * (u + face) - v * v);
        const wy = Math.exp(-u * u - (v + face) * (v + face));
        const k = j * cols + i;
        if (distance) {
          // Add momentum, letting compression ahead of the stroke build the crest.
          const coupling = -distance / (0.68 * scale * samples);
          vx[k] += (dx * force - vx[k]) * (1 - Math.exp(coupling * wx));
          vy[k] += (dy * force - vy[k]) * (1 - Math.exp(coupling * wy));
        } else if (pressed) {
          // A held finger presses water outwards.
          vx[k] += (u + face) * wx * 220 * STEP;
          vy[k] += (v + face) * wy * 220 * STEP;
        }
      }
    }
  }

  function propagate() {
    for (let j = 1; j < rows - 1; j++) {
      const end = (j + 1) * cols - 1;
      for (let k = j * cols + 1; k < end; k++) {
        vx[k] = (vx[k] + pressure * (lift[k] - lift[k + 1])) * damping[k];
        vy[k] = (vy[k] + pressure * (lift[k] - lift[k + cols])) * damping[k];
      }
    }
    let peak = 0;
    for (let j = 1; j < rows - 1; j++) {
      const ambient = drift * ((j - BORDER) * cell / height - 0.04);
      for (let i = 1, k = j * cols + 1; i < cols - 1; i++, k++) {
        const divergence = vx[k] - vx[k - 1] + vy[k] - vy[k - cols];
        lift[k] = (lift[k] - continuity * divergence) * damping[k];

        // Backtrace the moving water to transport the deformation of existing
        // swells. Successive pushes act on the already displaced surface.
        const ux = (vx[k] + vx[k - 1]) * 0.5;
        const uy = (vy[k] + vy[k - cols]) * 0.5;
        centreX[k] = ux;
        centreY[k] = uy;
        const x = Math.max(0, Math.min(cols - 1.001, i - (ambient + ux) * STEP / cell));
        const y = Math.max(0, Math.min(rows - 1.001, j - uy * STEP / cell));
        const ix = Math.floor(x), iy = Math.floor(y), from = ix + iy * cols;
        nextX[k] = (interpolate(shiftX, from, cols, x - ix, y - iy) + ux * STEP) * mix;
        nextY[k] = (interpolate(shiftY, from, cols, x - ix, y - iy) + uy * STEP) * mix;
        peak = Math.max(peak, Math.abs(lift[k]), Math.abs(ux), Math.abs(uy), Math.abs(nextX[k]), Math.abs(nextY[k]));
      }
    }
    [shiftX, nextX] = [nextX, shiftX];
    [shiftY, nextY] = [nextY, shiftY];
    return peak;
  }

  function advance(pointer, scroll = 0) {
    if (!pointer.dt || (!pointer.active && !active)) return false;
    if (pointer.active) {
      pendingX += pointer.dx;
      pendingY += pointer.dy;
      active = true;
    }
    remainder += Math.min(pointer.dt, 0.09);
    let steps = Math.floor(remainder / STEP + 1e-8);
    if (!steps) return false;
    remainder -= steps * STEP;
    const dx = pendingX / steps, dy = pendingY / steps;
    const samples = Math.min(16, Math.max(1, Math.ceil(Math.hypot(dx, dy) / spread)));
    pendingX = pendingY = 0;
    let peak;
    while (steps-- > 0) {
      if (pointer.active || dx || dy) {
        for (let i = 0; i < samples; i++) {
          const back = steps + i / samples;
          const y = pointer.y - back * dy;
          const surfaceY = (y - height * 0.04) / (1 + scroll / 0.59) + height * 0.04;
          push(pointer.x - back * dx, surfaceY, dx, dy, pointer.radius > 165, samples);
        }
      }
      peak = propagate();
    }
    // Pointer strength controls input cadence only. Allow waves to run until
    // the water itself is still, even after the cursor has left the page.
    if (!pointer.active && peak < 0.05) {
      active = false;
      remainder = 0;
      for (const values of [vx, vy, centreX, centreY, lift, shiftX, shiftY]) values.fill(0);
    }
    return true;
  }

  // Reuse one sample for all particles. The grid extends beyond the visible
  // surface so that wraparound and offscreen points have a defined velocity.
  const reading = { vx: 0, vy: 0, x: 0, y: 0, lift: 0 };
  function sample(x, y) {
    const u = Math.max(1, Math.min(cols - 1.001, x / cell + BORDER));
    const v = Math.max(1, Math.min(rows - 1.001, y / cell + BORDER));
    const i = Math.floor(u), j = Math.floor(v), k = j * cols + i;
    const a = u - i, b = v - j;
    reading.vx = interpolate(centreX, k, cols, a, b);
    reading.vy = interpolate(centreY, k, cols, a, b);
    reading.x = interpolate(shiftX, k, cols, a, b);
    reading.y = interpolate(shiftY, k, cols, a, b);
    reading.lift = interpolate(lift, k, cols, a, b);
    return reading;
  }

  return { advance, sample, get active() { return active; }, lift, cols, cell, offset: (BORDER + 0.5) * cell };
}
