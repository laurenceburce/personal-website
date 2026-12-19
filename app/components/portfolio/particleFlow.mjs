import { strokeRadius } from "./particleLayout.mjs";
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
  const ripple = new Float32Array(points.length / 4);
  const drift = current / (2 * CAMERA_HEIGHT * span);
  for (let i = 0; i < points.length; i += 4) {
    state[i] = 0.5 + 0.5 * points[i] / points[i + 1];
    state[i + 1] = CAMERA_HEIGHT / points[i + 1];
  }
  let moving = false, disturbed = false, surfaceChanged = false, lastWater;
  let rippling = false, rippleChanged = false;
  let pressure;

  function advance(pointer, width, height, scroll = 0, water) {
    const { dt, dx, dy, x, y, pressed } = pointer;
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
    const hasTaps = Boolean(water?.taps.length);
    rippleChanged = rippling || hasTaps;
    if (rippling && !hasTaps) ripple.fill(0);
    rippling = hasTaps;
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
    const reach = strokeRadius(width, pressed);
    const couplingLength = Math.min(22, reach * 0.3);
    const tx = distance ? dx / distance : 0, ty = distance ? dy / distance : 0;
    // Limit the speed along the stroke as a whole. Clipping just its depth
    // component would make a diagonal swipe drift away from the crest.
    const cursorSpeed = dt ? Math.min(distance / dt, width * 1.5) * (pressed ? 1.16 : 1) : 0;
    const depthSpeed = distance ? (pressed ? 620 : 500) * distance / (distance + 420 * dt) : 0;
    const speed = ty ? Math.min(cursorSpeed, depthSpeed / Math.abs(ty)) : cursorSpeed;
    const spreadSpeed = 195 * Math.min(260, cursorSpeed) / (cursorSpeed + 130);

    moving = false;
    for (let i = 0; i < state.length; i += 4) {
      const u = state[i], depth = state[i + 1];
      const oldX = state[i + 2], oldY = state[i + 3];
      let vx = oldX, vy = oldY;
      const waterSpeed = drift * depth;
      if (distance) {
        // Evaluate the stroke at mid-step, sweeping its length on fast flicks.
        const px = u * width - x + (oldX + waterSpeed * width) * dt * 0.5;
        const py = (0.04 + depth * (1 + scroll / CAMERA_HEIGHT)) * height - y + oldY * dt * 0.5;
        const t = distance < reach * 0.35 ? 0.5 : Math.max(0, Math.min(1, -(px * tx + py * ty) / distance));
        const rx = (px + t * dx) / reach, ry = (py + t * dy) / reach;
        const edge = 1 - rx * rx - ry * ry;
        if (edge > 0) {
          // All the foam in the same patch takes the same impulse.
          const side = tx * ry - ty * rx;
          const curl = 1.25 * side / (1 + 3 * (rx * rx + ry * ry));
          const coupling = 1 - Math.exp(-distance * edge * edge / couplingLength);
          // Water displaced by the leading edge escapes sideways. Reversing
          // the stroke reverses both the normal and the side, so this part of
          // the momentum keeps carrying the two flanks apart.
          const split = spreadSpeed * side * Math.min(2, 14 * Math.abs(side)) * edge * edge;
          vx += ((tx - ry * curl) * speed - ty * split - vx) * coupling;
          vy += (ty * speed + rx * curl * depthSpeed + tx * split - vy) * coupling;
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
        if (rippling) ripple[i / 4] = local.ripple;
        // At the horizon the same current covers less screen space. Taper
        // its projected motion so successive pushes cannot empty the back row.
        const perspective = Math.min(1, Math.max(0, (depth - 0.19) / 0.18));
        const entrainment = perspective / Math.sqrt(1 + (vx * vx + vy * vy) / (210 * 210));
        dxWater = local.vx * entrainment * dt / width;
        dyWater = local.vy * entrainment * perspective * dt / height;
      } else {
        surface[i + 2] = 0;
      }
      if (vx || vy) {
        // Apply one drag factor to the velocity vector so it keeps its heading.
        const speed2 = vx * vx + vy * vy;
        const drag = 1.05 + 0.75 * vy * vy / speed2;
        const decay = Math.exp(-drag * dt);
        const step = 0.5 * (1 - decay) / drag;
        dxWater += (oldX + vx) * step / width;
        dyWater += (oldY + vy) * step / height;
        const coasting = speed2 > 6.25;
        state[i + 2] = coasting ? vx * decay : 0;
        state[i + 3] = coasting ? vy * decay : 0;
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
        // Incoming water at the opposite edge has no outgoing momentum.
        state[i + 2] = state[i + 3] = 0;
        surface.fill(0, i, i + 4);
        ripple[i / 4] = 0;
      } else {
        surface[i] += dxWater * width;
        surface[i + 1] += dyWater * height;
      }
    }
    return true;
  }

  return {
    state, surface, ripple, advance,
    get surfaceChanged() { return surfaceChanged; },
    get rippleChanged() { return rippleChanged; }
  };
}
