import createParticlePressure from "./particlePressure.mjs";

const CAMERA_HEIGHT = 0.59;

function wrap(value, start, size) {
  return value - size * Math.floor((value - start) / size);
}

export default function createParticleFlow(points, current = 0, span = 1) {
  // State holds surface coordinates and velocity relative to the moving water.
  // Track the displacement of each parcel separately from the shared pressure.
  // Its original piece of the swell travels with it, even when it leaves a jet.
  const state = new Float32Array(points.length);
  const surface = new Float32Array(points.length);
  const drift = current / (2 * CAMERA_HEIGHT * span);
  for (let i = 0; i < points.length; i += 4) {
    state[i] = 0.5 + 0.5 * points[i] / points[i + 1];
    state[i + 1] = CAMERA_HEIGHT / points[i + 1];
  }
  let moving = false, disturbed = false, surfaceChanged = false, lastWater;
  let pressure;

  function advance(pointer, width, height, scroll = 0, water) {
    const { dt, dx, dy, x, y, radius } = pointer;
    const distance = Math.hypot(dx, dy);
    const resized = water !== lastWater && water?.modified;
    if (!width || !height || (!dt && !resized)) return false;
    if (!current && !distance && !moving && !water?.active && !disturbed && !resized) return false;

    const reseed = resized && !lastWater && !dt;
    if (resized && lastWater) {
      for (let i = 0; i < surface.length; i += 4) {
        surface[i] *= width / lastWater.width;
        surface[i + 1] *= height / lastWater.height;
      }
    }
    lastWater = water;
    const sampleSurface = Boolean(water?.active || resized);
    surfaceChanged = disturbed || sampleSurface || moving || distance > 0;
    disturbed = sampleSurface;
    if (surfaceChanged && !disturbed && !moving && !distance) {
      // Calm particles travel with their modified swell. Only pressure stops.
      for (let i = 2; i < surface.length; i += 4) surface[i] = 0;
    }
    if (!disturbed && !distance && !moving) {
      for (let i = 0; i < state.length; i += 4) {
        const next = state[i] + drift * state[i + 1] * dt;
        state[i] = wrap(next, -0.08, 1.16);
        if ((next < -0.08 || next >= 1.08) && (surface[i] || surface[i + 1] || surface[i + 3])) {
          surface.fill(0, i, i + 4);
          surfaceChanged = true;
        }
      }
      return true;
    }

    if (pressure === undefined) pressure = createParticlePressure(state, width, height);
    pressure?.update(dt);
    const reach = Math.min(radius * 0.74, width * 0.22);
    const pressed = radius > 165;
    const speed = Math.min(distance / dt, width * 1.5) * (pressed ? 1.16 : 1);
    const depthSpeed = (pressed ? 620 : 500) * distance / (distance + 420 * dt);
    const spreadSpeed = 195 * speed / (speed + 130);
    const tx = distance ? dx / distance : 0, ty = distance ? dy / distance : 0;

    moving = false;
    for (let i = 0; i < state.length; i += 4) {
      const u = state[i], depth = state[i + 1];
      const oldX = state[i + 2], oldY = state[i + 3];
      let vx = oldX, vy = oldY;
      const waterSpeed = drift * depth;
      // Exposed foam has more inertia than submerged points. Every point
      // responds to the stroke, with no fixed division into two populations.
      const exposure = Math.min(1, Math.max(0, points[i + 2] * 1.6 + 0.5));
      if (distance) {
        // Evaluate the stroke at mid-step, sweeping its length on fast flicks.
        const px = u * width - x + (oldX + waterSpeed * width) * dt * 0.5;
        const py = (0.04 + depth * (1 + scroll / CAMERA_HEIGHT)) * height - y + oldY * dt * 0.5;
        const t = distance < reach * 0.35 ? 0.5 : Math.max(0, Math.min(1, -(px * tx + py * ty) / distance));
        const rx = (px + t * dx) / reach, ry = (py + t * dy) / reach;
        const edge = 1 - rx * rx - ry * ry;
        if (edge > 0) {
          // Roll the sides of the jet around the cursor. Limit the tangential
          // impulse so it can deflect the flow without reversing the stroke.
          const side = tx * ry - ty * rx;
          const curl = 4 * side / (1 + 3 * (rx * rx + ry * ry));
          const mobility = 0.1 + 0.9 * exposure;
          const coupling = 1 - Math.exp(-distance * edge * edge * mobility / 22);
          // Water displaced by the leading edge escapes sideways. Reversing
          // the stroke reverses both the normal and the side, so this part of
          // the momentum keeps carrying the two flanks apart.
          const split = spreadSpeed * side * Math.min(2, 14 * Math.abs(side)) * edge * edge;
          vx += (((tx - ry * curl) * speed - ty * split) * mobility - vx) * coupling;
          vy += (((ty + rx * curl) * depthSpeed + tx * split) * mobility - vy) * coupling;
        }
      }

      // Water transports the whole neighbourhood, including points the
      // cursor never touched. Foam can coast faster than the underlying flow.
      let dxWater = 0, dyWater = 0;
      if (disturbed) {
        const local = water.sample(u * width, (0.04 + depth) * height, reseed);
        // Only a new scatter after a layout change needs the grid's estimate.
        if (reseed) {
          surface[i] = local.x;
          surface[i + 1] = local.y;
        }
        surface[i + 2] = local.lift;
        surface[i + 3] = local.turn;
        // At the horizon the same current covers less screen space. Taper
        // its projected motion so successive pushes cannot empty the back row.
        const perspective = Math.min(1, Math.max(0, (depth - 0.19) / 0.18));
        const shear = (local.vx * local.vx + local.vy * local.vy) * (1 - exposure);
        const entrainment = perspective / Math.sqrt(1 + shear / (120 * 120) + (vx * vx + vy * vy) / (210 * 210));
        // Each speck has a stable response to turbulent flow. Tying this to
        // the particle avoids changing direction every time the cursor turns.
        const eddy = (points[i + 3] - 0.5) * Math.min(0.88, local.turn * 0.24);
        dxWater = (local.vx - eddy * local.vy) * entrainment * dt / width;
        dyWater = (local.vy + eddy * local.vx) * entrainment * perspective * dt / height;
      } else {
        surface[i + 2] = 0;
      }
      if (vx || vy) {
        // Drag only acts on velocity relative to the current.
        const dragX = 1.05 + 3 * (1 - exposure);
        const dragY = 1.8 + 2 * (1 - exposure);
        const decayX = Math.exp(-dragX * dt), decayY = Math.exp(-dragY * dt);
        dxWater += (oldX + vx) * 0.5 * (1 - decayX) / (width * dragX);
        dyWater += (oldY + vy) * 0.5 * (1 - decayY) / (height * dragY);
        const coasting = vx * vx + vy * vy > 6.25;
        state[i + 2] = coasting ? vx * decayX : 0;
        state[i + 3] = coasting ? vy * decayY : 0;
        moving ||= coasting;
      }
      if (pressure) {
        const shift = pressure.sample(u, depth);
        dxWater += shift.x;
        dyWater += shift.y;
      }
      const nextX = u + waterSpeed * dt + dxWater;
      const nextY = depth + dyWater;
      state[i] = wrap(nextX, -0.08, 1.16);
      state[i + 1] = wrap(nextY, 0.19, 0.92);
      if (nextX < -0.08 || nextX >= 1.08 || nextY < 0.19 || nextY >= 1.11) {
        surface.fill(0, i, i + 4);
      } else {
        surface[i] += dxWater * width;
        surface[i + 1] += dyWater * height;
      }
    }
    return true;
  }

  return { state, surface, advance, get surfaceChanged() { return surfaceChanged; } };
}
