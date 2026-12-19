import { strokeRadius } from "./particleLayout.mjs";

// A stroke gathers one travelling crest. Local ripples dissipate in the
// shallow-water solver, but this part of the impulse travels to open water.
export default function createWaveFronts(width, height, previous) {
  // Resize positions and velocities together so an in-flight crest keeps
  // heading towards the same part of the edge.
  const fronts = previous ? previous.fronts.map(front => {
    const sx = width / previous.width, sy = height / previous.height;
    const scale = Math.hypot(front.tx * sx, front.ty * sy);
    return {
      x: front.x * sx, y: front.y * sy,
      tx: front.tx * sx / scale, ty: front.ty * sy / scale,
      speed: front.speed * scale, travel: front.travel * scale
    };
  }) : [];
  // A longer stroke gathers a wider crest. A tall portrait canvas shouldn't
  // make a small vertical swipe reach all the way across the screen.
  const radius = strokeRadius(width);
  const amplitude = 0.142 * Math.min(height, width * 1.1);
  let drawing = null, idle = 0;

  function advance(pointer, scroll) {
    const { dt, dx, dy, x, y } = pointer;
    const distance = pointer.active ? Math.hypot(dx, dy) : 0;
    const px = distance ? dx / distance : 0, py = distance ? dy / distance : 0;
    // Input can arrive less often than animation frames. Allow a short gap
    // between samples without splitting one gesture into many small waves.
    if (!distance) idle += dt;
    if (drawing && (idle >= 0.04 || (distance && px * drawing.tx + py * drawing.ty < 0.25))) {
      drawing = null;
    }
    for (const front of fronts) {
      if (front === drawing) continue;
      front.x += front.tx * front.speed * dt;
      front.y += front.ty * front.speed * dt;
    }
    if (!distance) return;
    idle = 0;
    if (!drawing) {
      drawing = { tx: px, ty: py, travel: 0, speed: 0 };
      fronts.push(drawing);
    }
    // Smooth the tangent by distance, so a tiny wobble during a flick cannot
    // redirect the whole crest. A reversal launches a separate wave.
    const follow = 1 - Math.exp(-distance / 32);
    const tx = drawing.tx + follow * (px - drawing.tx);
    const ty = drawing.ty + follow * (py - drawing.ty);
    const length = Math.hypot(tx, ty);
    drawing.tx = tx / length;
    drawing.ty = ty / length;
    drawing.x = x;
    drawing.y = (y - height * 0.04) / (1 + scroll / 0.59) + height * 0.04;
    const run = 1 / Math.hypot(drawing.tx / width, drawing.ty / height);
    const speed = Math.max(200, run * 0.32, Math.min(run * 0.68, distance / dt));
    drawing.speed += (speed - drawing.speed) * (drawing.travel ? follow : 1);
    drawing.travel += distance;
  }

  // Deposit the bowed crest and its forward current on the same grid as
  // pressure waves, so particles entering it from either side are carried too.
  function project(cell, border, cols, rows, lift, vx, vy, mixing) {
    for (let n = fronts.length - 1; n >= 0; n--) {
      const { x, y, tx, ty, speed, travel } = fronts[n];
      const released = fronts[n] !== drawing;
      const reach = Math.min(radius * 2, radius * 1.15 + 0.12 * travel);
      const strength = 1 - Math.exp(-travel / (0.7 * radius));
      const extentX = 2.2 * radius * Math.abs(tx) + reach * Math.abs(ty);
      const extentY = 2.2 * radius * Math.abs(ty) + reach * Math.abs(tx);
      if (x < -extentX || x > width + extentX || y < -extentY || y > height + extentY) {
        fronts.splice(n, 1);
        continue;
      }
      const x0 = Math.max(1, Math.floor((x - extentX) / cell) + border);
      const x1 = Math.min(cols - 2, (x + extentX) / cell + border);
      const y0 = Math.max(1, Math.floor((y - extentY) / cell) + border);
      const y1 = Math.min(rows - 2, (y + extentY) / cell + border);
      for (let j = y0; j <= y1; j++) {
        const dy = (j - border) * cell - y;
        for (let i = x0; i <= x1; i++) {
          const dx = (i - border) * cell - x;
          const side = (dy * tx - dx * ty) / reach;
          const along = (dx * tx + dy * ty) / radius + (0.95 * side + tx * 0.55) * side - 0.32;
          if (Math.abs(side) >= 1 || Math.abs(along) >= 1) continue;
          const profile = (1 - side * side) * (1 - along * along);
          const weight = strength * profile * profile;
          const k = j * cols + i;
          lift[k] += amplitude * weight;
          // While drawing, the cursor already supplies the forward velocity.
          if (released) {
            vx[k] += tx * speed * 0.54 * weight;
            vy[k] += ty * speed * 0.54 * weight;
            mixing[k] = Math.max(mixing[k], 1.4 * weight);
          }
        }
      }
    }
  }

  return { fronts, advance, project };
}
