const CAMERA_HEIGHT = 0.59;

function wrap(value, start, size) {
  return value - size * Math.floor((value - start) / size);
}

export default function createParticleFlow(points, current = 0, span = 1) {
  // State holds surface coordinates and velocity relative to the moving water.
  // Each particle samples the shared water for surface deformation and lift.
  const state = new Float32Array(points.length);
  const surface = new Float32Array(points.length / 4 * 3);
  const drift = current / (2 * CAMERA_HEIGHT * span);
  for (let i = 0; i < points.length; i += 4) {
    state[i] = 0.5 + 0.5 * points[i] / points[i + 1];
    state[i + 1] = CAMERA_HEIGHT / points[i + 1];
  }
  let moving = false, disturbed = false, surfaceChanged = false;

  function advance(pointer, width, height, scroll = 0, water) {
    const { dt, dx, dy, x, y, radius } = pointer;
    const distance = Math.hypot(dx, dy);
    if (!dt || !width || !height || (!current && !distance && !moving && !water?.active && !disturbed)) return false;

    surfaceChanged = disturbed || Boolean(water?.active);
    disturbed = Boolean(water?.active);
    if (surfaceChanged && !disturbed) surface.fill(0);
    if (!disturbed && !distance && !moving) {
      for (let i = 0; i < state.length; i += 4) {
        state[i] = wrap(state[i] + drift * state[i + 1] * dt, -0.08, 1.16);
      }
      return true;
    }

    const reach = radius * 0.74;
    const pressed = radius > 165;
    const speed = Math.min(distance / dt, width * 1.5) * (pressed ? 1.16 : 1);
    const depthSpeed = (pressed ? 620 : 500) * distance / (distance + 420 * dt);
    const tx = distance ? dx / distance : 0, ty = distance ? dy / distance : 0;

    moving = false;
    for (let i = 0, m = 0; i < state.length; i += 4, m += 3) {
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
          const curl = 4 * (tx * ry - ty * rx) / (1 + 3 * (rx * rx + ry * ry));
          const mobility = 0.1 + 0.9 * exposure;
          const coupling = 1 - Math.exp(-distance * edge * edge * mobility / 22);
          vx += ((tx - ry * curl) * speed * mobility - vx) * coupling;
          vy += ((ty + rx * curl) * depthSpeed * mobility - vy) * coupling;
        }
      }

      // Water transports the whole neighbourhood, including points the
      // cursor never touched. Foam can coast faster than the underlying flow.
      let dxWater = 0, dyWater = 0;
      if (disturbed) {
        const local = water.sample(u * width, (0.04 + depth) * height);
        surface[m] = local.x;
        surface[m + 1] = local.y;
        surface[m + 2] = local.lift;
        // At the horizon the same current covers less screen space. Taper
        // its projected motion so successive pushes cannot empty the back row.
        const perspective = Math.min(1, Math.max(0, (depth - 0.19) / 0.18));
        const shear = (local.vx * local.vx + local.vy * local.vy) * (1 - exposure);
        const entrainment = perspective / Math.sqrt(1 + shear / (120 * 120) + (vx * vx + vy * vy) / (210 * 210));
        dxWater = local.vx * entrainment * dt / width;
        dyWater = local.vy * entrainment * perspective * dt / height;
      }
      if (!vx && !vy) {
        state[i] = wrap(u + waterSpeed * dt + dxWater, -0.08, 1.16);
        state[i + 1] = wrap(depth + dyWater, 0.19, 0.92);
        continue;
      }

      // Only the induced velocity dissipates. There is no force pulling a
      // parcel back to its previous coordinates or locking in a second current.
      const dragX = 1.05 + 3 * (1 - exposure);
      const dragY = 1.8 + 2 * (1 - exposure);
      const decayX = Math.exp(-dragX * dt), decayY = Math.exp(-dragY * dt);
      const du = (oldX + vx) * 0.5 * (1 - decayX) / (width * dragX);
      const dv = (oldY + vy) * 0.5 * (1 - decayY) / (height * dragY);
      state[i] = wrap(u + waterSpeed * dt + dxWater + du, -0.08, 1.16);
      state[i + 1] = wrap(depth + dyWater + dv, 0.19, 0.92);
      const coasting = vx * vx + vy * vy > 6.25;
      state[i + 2] = coasting ? vx * decayX : 0;
      state[i + 3] = coasting ? vy * decayY : 0;

      moving ||= coasting;
    }
    return true;
  }

  return { state, surface, advance, get surfaceChanged() { return surfaceChanged; } };
}
