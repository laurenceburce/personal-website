import { strokeRadius } from "./particleLayout.mjs";
import createWaveFronts from "./waveFronts.mjs";

// Linear shallow water on a staggered grid. Heights live at cell centres,
// velocities on the right and bottom faces. Distances are in CSS pixels.
const STEP = 1 / 60;
const BORDER = 12;
const RIPPLE_SECONDS = 1.65;
const DEPTH_SCALE = 1.5; // foreshortening of the water plane

function interpolate(values, i, cols, x, y) {
  const a = values[i] + x * (values[i + 1] - values[i]);
  const b = values[i + cols] + x * (values[i + cols + 1] - values[i + cols]);
  return a + y * (b - a);
}

export default function createWaterSurface(width, height, current = 0, span = 1, previous) {
  // Fit the long axis to the longer side, including portrait screens.
  const cell = Math.max(8, Math.max(width, height) / 148, Math.min(width, height) / 84);
  const cols = Math.ceil(width / cell) + 2 * BORDER + 1;
  const rows = Math.ceil(height / cell) + 2 * BORDER + 1;
  const field = () => new Float32Array(cols * rows);
  const lift = field(), vx = field(), vy = field(), damping = field();
  const centreX = field(), centreY = field(), elevation = field();
  const waves = createWaveFronts(width, height, previous);
  const taps = previous?.taps.map(tap => ({ ...tap })) ?? [];
  // Keep the amount of mixing in the moving water after pressure settles.
  // The grid also seeds new particles when the layout changes density.
  const shiftX = field(), shiftY = field(), mixing = field();
  const fractions = new Float64Array(rows);
  const material = [shiftX, shiftY, mixing];
  // Keep the Courant number below 1/sqrt(2) in two dimensions.
  const speed = Math.min(0.60 * cell / STEP, Math.max(235, width * 0.32));
  const depth = Math.min(116, height * 0.24);
  const pressure = speed * speed / depth * STEP / cell;
  const continuity = depth * STEP / cell;
  const drift = width * current / (2 * 0.59 * span);
  // Widen the ripple across the water, keeping its depth and timing intact.
  const rippleWidth = Math.min(1.65, 1.25 + Math.max(0, width - 740) / 3000);
  let modified = Boolean(previous?.modified && previous.width && previous.height && width && height);
  let pendingX = 0, pendingY = 0, remainder = 0, active = waves.fronts.length > 0;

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
        mixing[k] = old.turn;
      }
    }
  }

  function project() {
    // Keep travelling crests out of the dissipative pressure integrator.
    elevation.set(lift);
    waves.project(cell, BORDER, cols, rows, elevation, centreX, centreY, mixing);
  }
  if (active) project();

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

  function surfaceY(y, scroll) {
    return (y - height * 0.04) / (1 + scroll / 0.59) + height * 0.04;
  }

  // The renderer supplies the water parcel under the pointer, before projection.
  function splash(u, depth) {
    taps.push({ u, depth, age: 0 });
    advanceRipples(0);
    modified = true;
  }

  function advanceRipples(dt) {
    for (let i = taps.length - 1; i >= 0; i--) {
      const tap = taps[i];
      tap.age += dt;
      if (tap.age >= RIPPLE_SECONDS) {
        taps.splice(i, 1);
        continue;
      }
      const scale = Math.min(1.25, Math.max(0.68, tap.depth / 0.5));
      tap.cx = (tap.u - 0.5) * width + drift * tap.depth * tap.age;
      // A small contact opens into the same travelling ripple.
      const opening = Math.min(1, tap.age / 0.35);
      tap.radius = (6 + 6 * opening + 82 * tap.age) * scale;
      tap.band = (8 + 5 * opening + 3 * tap.age) * scale;
      tap.amplitude = 16 * scale * (1 - tap.age / RIPPLE_SECONDS) ** 1.6;
    }
  }
  advanceRipples(0);

  // Sample each parcel directly. Near the horizon the gap between a
  // crest and trough is smaller than one cell of the pressure grid.
  function sampleRipples(x, y) {
    const row = y / height - 0.04;
    if (row <= 0) return;
    for (const tap of taps) {
      // In the water plane X varies with (u - 0.5) / row and Z with
      // 1 / row. Express both relative to the moving impact row.
      const ratio = tap.depth / row;
      const dz = (1 - ratio) * height * DEPTH_SCALE;
      if (Math.abs(dz) > tap.radius + 3 * tap.band) continue;
      const dx = (x - width / 2) * ratio - tap.cx;
      const distance = Math.sqrt((dx / rippleWidth) ** 2 + dz * dz);
      const phase = (distance - tap.radius) / tap.band;
      if (phase > 3 || phase < -5) continue;
      // Water moves out with the crest and back through its trailing
      // hollow. Project that velocity into the same coordinates as flow.
      const h = tap.amplitude * (Math.exp(-phase * phase)
        - 0.78 * Math.exp(-((phase + 1.45) ** 2)) + 0.38 * Math.exp(-((phase + 2.9) ** 2)));
      const velocity = 2.6 * h / (Math.max(distance, cell) * ratio * ratio);
      reading.ripple += h;
      reading.vx += velocity * (dx + tap.cx * (1 - ratio));
      reading.vy += velocity * dz * tap.depth / DEPTH_SCALE;
    }
  }

  function push(x, y, dx, dy, pressed, scale, samples) {
    const distance = Math.hypot(dx, dy);
    const cx = BORDER + x / cell, cy = BORDER + y / cell;
    const radius = 2.6 * scale / cell;
    const turn = 1.25 * distance / (scale * samples);
    const force = (pressed ? 1.55 : 1.28) * speed / (distance + speed * STEP);
    const coupling = -distance / (0.68 * scale * samples);
    const nx = distance ? -dy / distance : 0, ny = distance ? dx / distance : 0;
    const spreadSpeed = 0.52 * distance * force * speed * STEP / (speed * STEP + distance);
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
          // Accumulate local turnover from distance, including reversals.
          const du = u + fractions[j] * cell / scale;
          const weight = Math.max(0, 1 - (du * du + v * v) / 5.76);
          mixing[k] += turn * weight * weight * weight;

          // Split the flow across the stroke as well as along it. A return
          // stroke diverts oncoming water out to both sides of the wake.
          const side = u * nx + v * ny;
          const opposing = Math.max(0, -(dx * vx[k] + dy * vy[k]) / distance);
          const out = spreadSpeed + Math.min(speed, 2 * opposing);
          vx[k] += (force * dx + out * nx * (side + face * nx) - vx[k]) * (1 - Math.exp(coupling * wx));
          vy[k] += (force * dy + out * ny * (side + face * ny) - vy[k]) * (1 - Math.exp(coupling * wy));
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
    const rippling = taps.length > 0;
    if (rippling) advanceRipples(pointer.dt);
    if (!pointer.active && !active) {
      transport(pointer.dt);
      return rippling;
    }
    waves.advance(pointer, scroll);
    if (pointer.active) {
      pendingX += pointer.dx;
      pendingY += pointer.dy;
      active = true;
      modified = true;
    }
    remainder += Math.min(pointer.dt, 0.09);
    let steps = Math.floor(remainder / STEP + 1e-8);
    if (!steps) return rippling;
    remainder -= steps * STEP;
    const dx = pendingX / steps, dy = pendingY / steps;
    const spread = Math.max(1.4 * cell, strokeRadius(width, pointer.pressed) * 0.6);
    const samples = Math.min(16, Math.max(1, Math.ceil(Math.hypot(dx, dy) / spread)));
    pendingX = pendingY = 0;
    let peak;
    while (steps-- > 0) {
      transport(STEP);
      if (pointer.active || dx || dy) {
        for (let i = 0; i < samples; i++) {
          const back = steps + i / samples;
          const y = pointer.y - back * dy;
          push(pointer.x - back * dx, surfaceY(y, scroll), dx, dy, pointer.pressed, spread, samples);
        }
      }
      peak = propagate();
    }
    // Pointer strength controls input cadence only. Allow waves to run until
    // the water itself is still, even after the cursor has left the page.
    project();
    if (!pointer.active && !waves.fronts.length && peak < 0.05) {
      active = false;
      remainder = 0;
      for (const values of [vx, vy, centreX, centreY, lift, elevation]) values.fill(0);
    }
    return true;
  }

  // Reuse one sample for all particles. The grid extends beyond the visible
  // surface so that wraparound and offscreen points have a defined velocity.
  const reading = { vx: 0, vy: 0, x: 0, y: 0, lift: 0, turn: 0, ripple: 0 };
  function sample(x, y, includeShift = true) {
    const u = Math.max(1, Math.min(cols - 2.001, x / cell + BORDER));
    const v = Math.max(1, Math.min(rows - 1.001, y / cell + BORDER));
    const i = Math.floor(u), j = Math.floor(v), k = j * cols + i;
    const a = u - i, b = v - j;
    reading.vx = interpolate(centreX, k, cols, a, b);
    reading.vy = interpolate(centreY, k, cols, a, b);
    reading.x = includeShift ? readMaterial(shiftX, j, u, b) : 0;
    reading.y = includeShift ? readMaterial(shiftY, j, u, b) : 0;
    reading.turn = readMaterial(mixing, j, u, b);
    reading.lift = interpolate(elevation, k, cols, a, b);
    reading.ripple = 0;
    if (taps.length) sampleRipples(x, y);
    return reading;
  }

  return {
    advance, sample, splash, width, height, fronts: waves.fronts, lift, cols, cell, offset: (BORDER + 0.5) * cell,
    taps,
    get active() { return active || taps.length > 0; },
    get modified() { return modified; }
  };
}
