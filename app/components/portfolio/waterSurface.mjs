// Linear shallow water on a staggered grid. Heights live at cell centres,
// velocities on the right and bottom faces. Distances are in CSS pixels.
const STEP = 1 / 60;
const BORDER = 12;

function interpolate(values, i, cols, x, y) {
  const a = values[i] + x * (values[i + 1] - values[i]);
  const b = values[i + cols] + x * (values[i + cols + 1] - values[i + cols]);
  return a + y * (b - a);
}

export default function createWaterSurface(width, height, current = 0, span = 1, previous) {
  const cell = Math.max(8, width / 148, height / 84);
  const cols = Math.ceil(width / cell) + 2 * BORDER + 1;
  const rows = Math.ceil(height / cell) + 2 * BORDER + 1;
  const field = () => new Float32Array(cols * rows);
  const lift = field(), vx = field(), vy = field(), damping = field();
  const centreX = field(), centreY = field();
  // The shape travels with the swell. Pressure and velocity can die away
  // without undoing the displacement or the change in local wave direction.
  const shiftX = field(), shiftY = field(), rotation = field();
  const fractions = new Float64Array(rows);
  const material = [shiftX, shiftY, rotation];
  // Keep the Courant number below 1/sqrt(2) in two dimensions.
  const speed = Math.min(0.60 * cell / STEP, Math.max(235, width * 0.32));
  const depth = Math.min(116, height * 0.24);
  const pressure = speed * speed / depth * STEP / cell;
  const continuity = depth * STEP / cell;
  const spread = Math.min(72, Math.max(38, width * 0.048));
  const drift = width * current / (2 * 0.59 * span);
  let modified = Boolean(previous?.modified && previous.width && previous.height && width && height);
  let pendingX = 0, pendingY = 0, remainder = 0, active = false;

  // Absorb outgoing waves beyond the edges of the canvas.
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const edge = Math.min(i, j, cols - 1 - i, rows - 1 - j);
      const absorb = Math.max(0, 1 - edge / BORDER);
      const k = j * cols + i;
      damping[k] = Math.exp(-(0.56 + 40 * absorb ** 2) * STEP);
      // Preserve the modified swell across changes of viewport size.
      if (modified) {
        const x = (i - BORDER) * cell / width, y = (j - BORDER) * cell / height;
        const old = previous.sample(x * previous.width, y * previous.height);
        shiftX[k] = old.x * width / previous.width;
        shiftY[k] = old.y * height / previous.height;
        rotation[k] = old.turn;
      }
    }
  }

  // Each row moves at the same projected speed as its particles. Keep
  // sub-cell travel separately: repeated interpolation would diffuse a changed
  // crest back into the original one. Only incoming water starts unmodified.
  function transport(dt) {
    if (!drift || !modified) return;
    for (let j = 1; j < rows - 1; j++) {
      const depth = (j - BORDER) * cell / height - 0.04;
      const travel = fractions[j] + drift * depth * dt / cell;
      const cells = Math.trunc(travel);
      fractions[j] = travel - cells;
      if (!cells) continue;
      const start = j * cols, end = start + cols;
      for (const field of material) {
        if (cells > 0) {
          field.copyWithin(start + cells, start, end - cells);
          field.fill(0, start, start + cells);
        } else {
          field.copyWithin(start, start - cells, end);
          field.fill(0, end + cells, end);
        }
      }
    }
  }

  // Interpolate in the moving rows, which can have different offsets.
  function readRow(values, j, x) {
    const position = x - fractions[j];
    const i = Math.floor(position), k = j * cols + i;
    return values[k] + (position - i) * (values[k + 1] - values[k]);
  }

  function readMaterial(values, j, x, y) {
    const a = readRow(values, j, x);
    return a + y * (readRow(values, j + 1, x) - a);
  }

  function push(x, y, dx, dy, pressed, samples) {
    const distance = Math.hypot(dx, dy);
    const scale = spread * (pressed ? 1.35 : 1);
    const cx = BORDER + x / cell, cy = BORDER + y / cell;
    const radius = 2.6 * scale / cell;
    const turn = 1.25 * distance / (scale * samples);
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
          // A stroke turns the local slopes of the swell itself. Use distance
          // travelled so reversing a stroke stirs it again, never rewinds it.
          const du = u + fractions[j] * cell / scale;
          const weight = Math.max(0, 1 - (du * du + v * v) / 5.76);
          rotation[k] += turn * weight * weight * weight;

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
      const fraction = fractions[j];
      const side = fraction > 0 ? 1 : -1;
      const blend = Math.abs(fraction);
      for (let i = 1, k = j * cols + 1; i < cols - 1; i++, k++) {
        const divergence = vx[k] - vx[k - 1] + vy[k] - vy[k - cols];
        lift[k] = (lift[k] - continuity * divergence) * damping[k];

        // Integrate velocity at the material nodes. Fractional row offsets
        // shift the sample location, never the stored displacement.
        const ux = (vx[k] + vx[k - 1]) * 0.5;
        const uy = (vy[k] + vy[k - cols]) * 0.5;
        centreX[k] = ux;
        centreY[k] = uy;
        const adjacent = k + side;
        const nextX = (vx[adjacent] + vx[adjacent - 1]) * 0.5;
        const nextY = (vy[adjacent] + vy[adjacent - cols]) * 0.5;
        shiftX[k] += (ux + blend * (nextX - ux)) * STEP;
        shiftY[k] += (uy + blend * (nextY - uy)) * STEP;
        peak = Math.max(peak, Math.abs(lift[k]), Math.abs(ux), Math.abs(uy));
      }
    }
    return peak;
  }

  function advance(pointer, scroll = 0) {
    if (!pointer.dt || !width || !height) return false;
    if (!pointer.active && !active) {
      transport(pointer.dt);
      return false;
    }
    if (pointer.active) {
      pendingX += pointer.dx;
      pendingY += pointer.dy;
      active = true;
      modified = true;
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
      transport(STEP);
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
      for (const values of [vx, vy, centreX, centreY, lift]) values.fill(0);
    }
    return true;
  }

  // Reuse one sample for all particles. The grid extends beyond the visible
  // surface so that wraparound and offscreen points have a defined velocity.
  const reading = { vx: 0, vy: 0, x: 0, y: 0, lift: 0, turn: 0 };
  function sample(x, y) {
    const u = Math.max(1, Math.min(cols - 2.001, x / cell + BORDER));
    const v = Math.max(1, Math.min(rows - 1.001, y / cell + BORDER));
    const i = Math.floor(u), j = Math.floor(v), k = j * cols + i;
    const a = u - i, b = v - j;
    reading.vx = interpolate(centreX, k, cols, a, b);
    reading.vy = interpolate(centreY, k, cols, a, b);
    reading.x = readMaterial(shiftX, j, u, b);
    reading.y = readMaterial(shiftY, j, u, b);
    reading.turn = readMaterial(rotation, j, u, b);
    reading.lift = interpolate(lift, k, cols, a, b);
    return reading;
  }

  return {
    advance, sample, width, height, lift, cols, cell, offset: (BORDER + 0.5) * cell,
    get active() { return active; },
    get modified() { return modified; }
  };
}
