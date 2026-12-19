// A damped wave equation on a coarse grid, independent of the ocean's own motion.
// All distances are in CSS pixels. The fixed step keeps c * dt / cell below 1/√2.
const STEP = 1 / 60;
const SPEED = 184;
const BORDER = 14;

export default function createWaterSurface(width, height) {
  const cell = Math.max(5, width / 250, height / 140);
  const cols = Math.ceil(width / cell) + 2 * BORDER + 1;
  const rows = Math.ceil(height / cell) + 2 * BORDER + 1;
  const lift = new Float32Array(cols * rows);
  const velocity = new Float32Array(lift.length);
  const damping = new Float32Array(lift.length);
  const spread = Math.min(44, Math.max(27, width * 0.034));
  const acceleration = (SPEED / cell) ** 2 * STEP;
  let pendingX = 0, pendingY = 0, remainder = 0, active = false;

  // Absorb waves outside the view instead of reflecting them off the screen.
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const edge = Math.min(i, j, cols - 1 - i, rows - 1 - j);
      const absorb = Math.max(0, 1 - edge / BORDER);
      damping[j * cols + i] = Math.exp(-(3.5 + 40 * absorb ** 2) * STEP);
    }
  }

  function push(x, y, dx, dy, pressure) {
    // A stroke displaces water ahead of the hand and draws it down behind.
    // A resting hand leaves only a shallow depression.
    const distance = Math.hypot(dx, dy);
    const lead = 0.65 * spread / Math.max(420 * STEP, distance);
    const cx = BORDER + (x + lead * dx) / cell;
    const cy = BORDER + (y + lead * dy) / cell;
    const radius = 3 * spread / cell;
    const force = pressure * 29 * Math.min(1, 1100 * STEP / Math.max(distance, 0.01));
    const x0 = Math.max(1, Math.floor(cx - radius)), x1 = Math.min(cols - 2, cx + radius);
    const y0 = Math.max(1, Math.floor(cy - radius)), y1 = Math.min(rows - 2, cy + radius);
    for (let j = y0; j <= y1; j++) {
      const v = (j - cy) * cell / spread;
      for (let i = x0; i <= x1; i++) {
        const u = (i - cx) * cell / spread;
        const weight = Math.exp(-0.88 * (u * u + v * v));
        velocity[j * cols + i] += weight * (force * (u * dx + v * dy) - 320 * STEP * pressure);
      }
    }
  }

  function propagate() {
    for (let j = 1; j < rows - 1; j++) {
      const end = (j + 1) * cols - 1;
      for (let k = j * cols + 1; k < end; k++) {
        const laplacian = lift[k - 1] + lift[k + 1] + lift[k - cols] + lift[k + cols] - 4 * lift[k];
        velocity[k] = (velocity[k] + acceleration * laplacian - 6 * STEP * lift[k]) * damping[k];
      }
    }
    for (let k = 0; k < lift.length; k++) lift[k] += velocity[k] * STEP;
  }

  function advance(pointer) {
    if (!pointer.strength) {
      if (active) {
        lift.fill(0);
        velocity.fill(0);
        pendingX = pendingY = remainder = 0;
        active = false;
      }
      return false;
    }
    active = true;
    if (pointer.active) {
      pendingX += pointer.dx;
      pendingY += pointer.dy;
    }
    remainder += Math.min(pointer.dt, 0.09);
    let steps = Math.floor(remainder / STEP + 1e-8);
    if (!steps) return false;
    remainder -= steps * STEP;
    // Sweep along the stroke, including the samples between rendered frames.
    const dx = pendingX / steps, dy = pendingY / steps;
    const samples = Math.min(16, Math.max(1, Math.ceil(Math.hypot(dx, dy) / spread)));
    const pressure = (pointer.radius > 165 ? 1.3 : 1) / samples;
    pendingX = pendingY = 0;
    while (steps-- > 0) {
      if (pointer.active || dx || dy) {
        for (let i = 0; i < samples; i++) {
          const back = steps + i / samples;
          push(pointer.x - back * dx, pointer.y - back * dy, dx, dy, pressure);
        }
      }
      propagate();
    }
    return true;
  }

  const offset = (BORDER + 0.5) * cell;
  return { advance, lift, cols, rows, cell, offset };
}
