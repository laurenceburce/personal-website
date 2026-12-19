import { particleLayout } from "../app/components/portfolio/particleLayout.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import createParticleFlow from "../app/components/portfolio/particleFlow.mjs";
import createWaterSurface from "../app/components/portfolio/waterSurface.mjs";
import createWavePattern from "../app/components/portfolio/wavePattern.mjs";

test("each visit can have different waves, but repainting a paused frame keeps its shape", () => {
  const sample = createWavePattern(() => 0.2);
  const initial = sample(0).slice();
  const other = createWavePattern(() => 0.8)(0);
  assert.notEqual(initial[0], other[0]); // direction
  assert.notEqual(initial[1], other[1]); // spacing
  assert.notEqual(initial[2], other[2]); // phase
  assert.notEqual(initial[3], other[3]); // height
  assert.deepEqual(sample(0), initial);
});

test("new wave shapes blend in continuously after the initial targets are reached", () => {
  let value = 0.5; // The first transition lasts 18 seconds.
  const sample = createWavePattern(() => value);
  const initial = sample(0).slice();
  value = 0.9;
  const before = sample(17.999).slice();
  const after = sample(18.001);
  assert.ok(after.every((v, i) => Math.abs(v - before[i]) < 0.005));
  const later = sample(30);
  assert.notEqual(later[1], initial[1]);
  assert.notEqual(later[3], initial[3]);
  assert.ok(later.every(Number.isFinite));
});

const pointer = (x, overrides) => ({
  active: true, strength: 1, pressed: false, x, y: 175, dx: 0, dy: 0, dt: 1 / 60, ...overrides
});

test("the prevailing current carries idle particles sideways, faster in the foreground", () => {
  for (const direction of [-1, 1]) {
    const flow = createParticleFlow([0, 2, 0.3, 1, 0, 1, -0.2, 1], direction * 0.096);
    const idle = pointer(0, { active: false, strength: 0 });
    for (let i = 0; i < 60; i++) flow.advance(idle, 1440, 500);
    const far = direction * (flow.state[0] - 0.5);
    const near = direction * (flow.state[4] - 0.5);
    assert.ok(far > 0.015 && near > far);
    const paused = flow.state.slice();
    flow.advance({ ...idle, dt: 0 }, 1440, 500);
    assert.deepEqual(flow.state, paused);
  }
});

test("crests and idle particles travel together at every depth and layout width", () => {
  for (const value of [0.2, 0.8]) {
    const sample = createWavePattern(() => value);
    const start = sample(0).slice();
    const end = sample(1);
    for (const span of [0.62, 1]) {
      for (const z of [1, 2]) {
        const flow = createParticleFlow([0, z, 0, 1], sample.current, span);
        for (let i = 0; i < 60; i++) flow.advance(pointer(0), 1200, 500);
        const travel = (flow.state[0] * 2 - 1) * span * z;
        for (let i = 0; i < 16; i += 4) {
          const crestTravel = -(end[i + 2] - start[i + 2]) / start[i];
          assert.ok(Math.abs(travel - crestTravel) < 0.00001);
        }
      }
    }
  }
});

test("a stroke pushes both flanks forward and deflects them in opposite depth directions", () => {
  const flow = createParticleFlow([
    0.04, 1, 0.4, 1, 0.05, 1.25, 0.4, 1, // points on either side of the cursor
    0, 0.90, 0.4, 1, 0, 1.45, 0.4, 1,    // inside the narrower stroke
    0, 0.85, 0.4, 1, 0, 1.6, 0.4, 1       // outside it
  ]);
  flow.advance(pointer(505, { dx: 10, y: 285 }), 1000, 500);
  assert.ok(flow.state[2] > 0 && flow.state[6] > 0);
  assert.ok(flow.state[3] > 0 && flow.state[7] < 0);
  assert.ok(flow.state[10] > 0 && flow.state[14] > 0);
  assert.equal(flow.state[18], 0);
  assert.equal(flow.state[22], 0);
});

test("a short vertical swipe stays local in both phone views and on desktop", () => {
  for (const [width, height] of [[390, 615], [390, 1198], [1440, 720]]) {
    const x = width / 2, y = 0.63 * height;
    const outside = width === 390 ? 65 : 100;
    const flow = createParticleFlow([0, 1, 0, 1, 2 * outside / width, 1, 0, 1]);
    const water = createWaterSurface(width, height);
    for (let i = 1; i <= 5; i++) {
      const stroke = pointer(x, { y: y + 6 * i, dy: 6, pressed: true });
      water.advance(stroke);
      flow.advance(stroke, width, height, 0, water);
    }
    assert.ok(flow.state[3] > 100);
    assert.equal(flow.state[7], 0);
    // Also check the shared crest, separate from the direct particle impulse.
    assert.ok(water.sample(x, y + 45).lift > 10);
    assert.ok(Math.abs(water.sample(x + outside + 25, y + 45).lift) < 1);
  }
});

test("a pushed parcel coasts, then rejoins the current at its new position", () => {
  const flow = createParticleFlow([0, 1, 0.4, 1], -0.096);
  flow.advance(pointer(525, { dx: 50, y: 315 }), 1000, 500);
  const idle = pointer(525, { active: false });
  for (let i = 0; i < 6; i++) flow.advance(idle, 1000, 500);
  assert.ok(flow.state[0] > 0.6);

  for (let i = 0; i < 480; i++) flow.advance(idle, 1000, 500);
  assert.equal(flow.state[2], 0);
  const x = flow.state[0];
  flow.advance(idle, 1000, 500);
  assert.ok(Math.abs(flow.state[0] - x + 0.096 / 120) < 0.00001);
});

test("a half-width swipe can carry a surface particle across the screen against the current", () => {
  for (const width of [390, 1440, 2560]) {
    for (const direction of [-1, 1]) {
      const flow = createParticleFlow([-0.8 * direction, 1, 0.34, 1], -direction * 0.096);
      const water = createWaterSurface(width, 500, -direction * 0.096);
      // Starting 10% from one edge, sweep for half a second and then let go.
      let position = 0.1;
      for (let frame = 1; frame <= 100 && position < 0.9; frame++) {
        const active = frame <= 30;
        const x = width * (0.5 + direction * (Math.min(frame, 30) / 60 - 0.43));
        const input = pointer(x, { active, y: 315, dx: active ? direction * width / 60 : 0 });
        water.advance(input);
        flow.advance(input, width, 500, 0, water);
        const next = 0.5 + direction * (flow.state[0] - 0.5);
        // A wrap at the starting edge must never count as crossing the screen.
        assert.ok(next >= position && next - position < 0.04);
        if (frame === 30) assert.ok(next > 0.35 && next < 0.65);
        position = next;
      }
      assert.ok(position >= 0.9);
    }
  }
});

// A mobile point at the center of a 1000 × 500 surface, plus one out of reach.
function particleSweep(dx, dy, fps = 60) {
  const flow = createParticleFlow([0, 1, 0.49, 1, -0.9, 1, 0.49, 1]);
  for (let frame = 1; frame <= fps / 2; frame++) {
    const t = frame / fps - 0.5;
    flow.advance(pointer(500 + dx * t, {
      y: 315 + dy * t, dx: dx / fps, dy: dy / fps, dt: 1 / fps
    }), 1000, 500);
  }
  return flow;
}

test("particles coast along the stroke and keep their new position after the wake fades", () => {
  for (const [dx, dy] of [[420, 0], [-420, 0], [0, 320], [0, -320], [320, -240]]) {
    const flow = particleSweep(dx, dy);
    const projected = () => (flow.state[0] - 0.5) * 1000 * dx + (flow.state[1] - 0.59) * 500 * dy;
    const release = projected();
    assert.ok(release > 0);
    const resting = pointer(500, { y: 315, active: false, strength: 0 });
    for (let i = 0; i < 300; i++) {
      const before = projected();
      flow.advance(resting, 1000, 500);
      assert.ok(projected() >= before);
    }
    assert.ok(projected() > release + 40 * Math.hypot(dx, dy));
    assert.equal(flow.advance(resting, 1000, 500), false);
    assert.equal(flow.state[4], Math.fround(0.05));
  }
});

test("strokes cover gaps between samples, respond to speed, and can redirect a current", () => {
  const flow = particleSweep(600, 0);
  assert.ok(flow.state[2] > particleSweep(120, 0).state[2]);
  const x = flow.state[0] * 1000;
  flow.advance(pointer(x - 170, { y: 315, dx: -340 }), 1000, 500);
  assert.ok(flow.state[2] < 0);
  assert.ok(flow.state[0] * 1000 < x);
  assert.ok(Math.abs(flow.state[3]) < 1e-6);
});

test("particle momentum is consistent across frame rates", () => {
  const reference = particleSweep(420, 0);
  for (const fps of [30, 120]) {
    const sample = particleSweep(420, 0, fps);
    assert.ok(Math.abs(sample.state[0] - reference.state[0]) * 1000 < 5);
    assert.ok(Math.abs(sample.state[2] - reference.state[2]) < 10);
  }
});

test("a stationary pointer adds no impulse and a paused frame preserves momentum", () => {
  const flow = createParticleFlow([0, 1, 0.49, 1]);
  const still = pointer(500, { y: 315, pressed: true });
  assert.equal(flow.advance(still, 1000, 500), false);
  flow.advance({ ...still, dx: 40 }, 1000, 500);
  const paused = flow.state.slice();
  assert.equal(flow.advance({ ...still, dt: 0 }, 1000, 500), false);
  assert.deepEqual(flow.state, paused);
  flow.advance(still, 1000, 500);
  assert.ok(flow.state[0] > paused[0]);
  assert.ok(flow.state[2] > 0 && flow.state[2] < paused[2]);
});

function sweep(fps, direction = 1) {
  const water = createWaterSurface(1280, 434);
  for (let frame = 0; frame <= fps; frame++) {
    const x = 600 + direction * 360 * (frame / fps - 1);
    water.advance(pointer(x, { dt: 1 / fps, dx: frame ? direction * 360 / fps : 0 }));
  }
  return water;
}

function crest({ lift, cols, offset, cell }) {
  let peak = 0;
  for (let i = 1; i < lift.length; i++) {
    if (lift[i] > lift[peak]) peak = i;
  }
  return { x: (peak % cols + 0.5) * cell - offset, height: lift[peak] };
}

test("a stroke forms a local crest that travels in the direction of the stroke", () => {
  for (const direction of [1, -1]) {
    const water = sweep(60, direction);
    const front = crest(water);
    assert.ok(front.height > 30);
    assert.ok((front.x - 600) * direction > 0);
    for (let i = 0; i < 18; i++) water.advance(pointer(600, { active: false }));
    const after = crest(water);
    assert.ok((after.x - front.x) * direction > 35);
    assert.ok(after.height > 4 && after.height < front.height);
    for (let i = 0; i < water.lift.length; i++) {
      const x = (i % water.cols + 0.5) * water.cell - water.offset;
      if ((x - 600) * direction > 360) assert.ok(Math.abs(water.lift[i]) < 0.01);
    }
    for (let i = 0; i < 300; i++) water.advance(pointer(600, { active: false, strength: 0 }));
    assert.ok(water.lift.every(value => Math.abs(value) < 0.2));
  }
});

test("water carries a stroke into an untouched swell after the pointer leaves", () => {
  for (const direction of [-1, 1]) {
    const width = 1280, height = 434;
    const water = createWaterSurface(width, height);
    // Place a particle 240px past the end of the stroke, beyond the brush.
    const x = 600 + direction * 240;
    const z = 0.59 / (175 / height - 0.04);
    const flow = createParticleFlow([(2 * x / width - 1) * z, z, 0, 1]);
    function step(input) {
      water.advance(input);
      flow.advance(input, width, height, 0, water);
    }
    for (let i = 1; i <= 60; i++) {
      step(pointer(600 + direction * 6 * (i - 60), { dx: direction * 6 }));
    }
    const travelled = () => direction * (flow.state[0] * width - x);
    assert.ok(Math.abs(travelled()) < 0.01);
    assert.ok(Math.abs(flow.surface[2]) < 0.01);

    const idle = pointer(600, { active: false, strength: 0 });
    for (let i = 0; i < 42; i++) step(idle);
    assert.equal(flow.state[2], 0); // no direct cursor impulse
    assert.ok(travelled() > 6);
    assert.ok(flow.surface[2] > 10); // the crest has reached the particle
    for (let i = 0; i < 108; i++) step(idle);
    assert.ok(travelled() > 15);
    assert.ok(direction * flow.surface[0] > 8); // the surrounding swell has moved
    assert.ok(Math.abs(flow.surface[2]) < 2);
  }
});

test("a fixed simulation step keeps motion consistent across frame rates", () => {
  const front = crest(sweep(60));
  for (const fps of [30, 120]) {
    const sample = crest(sweep(fps));
    assert.ok(Math.abs(sample.x - front.x) < 10);
    assert.ok(Math.abs(sample.height - front.height) < 3);
  }
});

test("taps begin in a small patch before the ripple spreads", () => {
  for (const [width, height] of [[390, 615], [390, 1198], [1440, 720]]) {
    const water = createWaterSurface(width, height);
    const sample = dx => water.sample(width / 2 + dx, height * 0.54).ripple;
    water.splash(0.5, 0.5);
    assert.ok(sample(8) > 10);
    assert.ok(Math.abs(sample(40)) < 0.1);
    for (let i = 0; i < 12; i++) water.advance(pointer(0, { active: false }));
    assert.ok(sample(40) > 5);
  }
});

test("a tap ripple rolls through the surface slowly and is foreshortened in depth", () => {
  const water = createWaterSurface(390, 450);
  const idle = pointer(0, { active: false, strength: 0 });
  const ripple = (dx, dy) => water.sample(195 + dx, 243 + dy).ripple;
  water.splash(0.5, 0.5);
  for (let i = 0; i < 6; i++) water.advance(idle);
  assert.ok(ripple(0, 0) < -5);
  for (let i = 6; i < 24; i++) water.advance(idle);
  assert.ok(ripple(0, 0) > 1);
  // At 0.4 s the same crest has travelled farther sideways than in depth.
  for (const side of [-1, 1]) {
    assert.ok(ripple(side * 58, 0) > 7);
    assert.ok(ripple(0, side * 15) > 5);
    assert.ok(Math.abs(ripple(0, side * 46)) < 0.1);
    assert.ok(Math.abs(ripple(side * 100, 0)) < 0.1);
  }
  for (let i = 24; i < 48; i++) water.advance(idle);
  assert.ok(ripple(100, 0) > 4);
  assert.equal(water.fronts.length, 0);
  for (let i = 0; i < 120 && water.active; i++) water.advance(idle);
  assert.equal(water.active, false);
  assert.equal(ripple(100, 0), 0);
});

test("wider screens extend the ripple sideways while preserving its depth and duration", () => {
  const idle = pointer(0, { active: false });
  const phone = createWaterSurface(390, 450);
  const desktop = createWaterSurface(1920, 450);
  for (const water of [phone, desktop]) {
    water.splash(0.5, 0.5);
    for (let i = 0; i < 48; i++) water.advance(idle);
  }
  assert.ok(phone.sample(195 + 130, 243).ripple < 1);
  assert.ok(desktop.sample(960 + 130, 243).ripple > 4);
  assert.equal(desktop.sample(960, 272).ripple, phone.sample(195, 272).ripple);
  for (let i = 0; i < 60; i++) {
    phone.advance(idle);
    desktop.advance(idle);
    assert.equal(desktop.active, phone.active);
  }
  assert.equal(desktop.active, false);
});

test("ripples drift with the water and displace existing foam without breaking the swell", () => {
  const width = 390, height = 450, span = 0.62, depth = 0.5;
  const z = 0.59 / depth;
  for (const current of [-0.096, 0.096]) {
    const water = createWaterSurface(width, height, current, span);
    const flow = createParticleFlow([2 * 58 * z / width, z, 0, 1], current, span);
    const idle = pointer(0, { active: false });
    const step = () => {
      water.advance(idle);
      flow.advance(idle, width, height, 0, water);
    };
    water.splash(0.5, depth);
    for (let i = 0; i < 24; i++) step();
    assert.ok(flow.ripple[0] > 5);
    assert.ok(flow.surface[0] > 1);
    assert.equal(flow.surface[3], 0);
    for (let i = 24; i < 48; i++) step();
    const drift = width * current * 0.8 / (2 * span * z);
    for (const side of [-1, 1]) {
      const x = width / 2 + side * 100;
      assert.ok(water.sample(x + drift, 243).ripple > 4);
      assert.ok(water.sample(x, 243).ripple < 2);
    }
    for (let i = 0; i < 90; i++) step();
    assert.equal(flow.ripple[0], 0);
    assert.equal(flow.rippleChanged, false);
  }
});

test("holding the pointer creates a shallow depression and pausing preserves the surface", () => {
  const water = createWaterSurface(390, 448);
  for (let i = 0; i < 90; i++) water.advance(pointer(200, { pressed: true }));
  assert.ok(water.lift.some(v => v < -2));
  assert.ok(water.lift.every(v => Math.abs(v) < 25));
  const paused = water.lift.slice();
  const idle = pointer(200, { active: false, strength: 0 });
  assert.equal(water.advance({ ...idle, dt: 0 }), false);
  assert.deepEqual(water.lift, paused);
  for (let i = 0; i < 1200 && water.active; i++) water.advance(idle);
  assert.ok(water.lift.every(v => v === 0));
  assert.equal(water.advance(idle), false);
});

test("the changed crest travels with the swell and survives the pressure settling", () => {
  const width = 900, height = 400, depth = 0.36;
  const y = (0.04 + depth) * height;
  for (const current of [-0.035, 0, 0.035]) {
    const water = createWaterSurface(width, height, current);
    for (let i = 1; i <= 36; i++) {
      water.advance(pointer(200 + 10 * i, { y, dx: 10 }));
    }
    const turn = water.sample(390, y).turn;
    assert.ok(turn > 2);
    assert.equal(water.sample(820, y).turn, 0);

    const idle = pointer(560, { active: false, strength: 0 });
    const speed = current * width * depth / (2 * 0.59);
    for (let frame = 1; frame <= 1200; frame++) {
      water.advance(idle);
      if (frame % 60 === 0) {
        const x = 390 + speed * frame / 60;
        assert.ok(Math.abs(water.sample(x, y).turn - turn) < 0.01);
      }
    }
    assert.equal(water.active, false);
    const x = 390 + speed * 20;
    const settled = water.sample(x, y);
    assert.equal(settled.lift, 0);
    assert.ok(settled.x > 100);

    // Even a new particle entering this water should see the altered crest.
    const resized = createWaterSurface(2 * width, 2 * height, current, 1, water);
    const z = 0.59 / depth;
    const flow = createParticleFlow([(2 * x / width - 1) * z, z, 0, 1], current);
    flow.advance({ ...idle, dt: 0 }, 2 * width, 2 * height, 0, resized);
    assert.ok(Math.abs(flow.surface[3] - turn) < 0.02);
    for (let i = 0; i < 60; i++) flow.advance(idle, 2 * width, 2 * height, 0, resized);
    assert.ok(Math.abs(flow.surface[3] - turn) < 0.02);
  }
});

test("opposite swipes through the same water continue to change its shape", () => {
  const water = createWaterSurface(900, 400);
  for (let x = 210; x <= 560; x += 10) water.advance(pointer(x, { dx: 10 }));
  const first = water.sample(380, 175).turn;
  for (let x = 550; x >= 200; x -= 10) water.advance(pointer(x, { dx: -10 }));
  assert.ok(water.sample(380, 175).turn > first + 1);
});

test("short vertical reversals split a crest and carry its particles apart after release", () => {
  const width = 980, height = 760, x = width / 2, y = height * 0.63;
  const offsets = [-25, 25];
  for (const fps of [30, 60, 120]) {
    const water = createWaterSurface(width, height);
    const flow = createParticleFlow(offsets.flatMap(offset => [2 * offset / width, 1, 0.46, 0.5]));
    let previous = 0;
    const step = (offset, active) => {
      const input = pointer(x, { y: y + offset, dy: offset - previous, dt: 1 / fps, active });
      water.advance(input);
      flow.advance(input, width, height, 0, water);
      previous = offset;
    };
    // Two small up-and-down cycles that end exactly where they started.
    for (let i = 1; i <= 2 * fps / 3; i++) step(12 * Math.sin(6 * Math.PI * i / fps), true);
    const spread = () => width * (flow.state[4] - flow.state[0]);
    const released = spread();
    assert.ok(released > 80);
    assert.ok(flow.state[2] < 0 && flow.state[6] > 0);
    for (let i = 0; i < fps / 2; i++) step(0, false);
    assert.ok(spread() > released + 25);
    // The renderer must sample each parcel's own part of the original
    // crest, including the distance it coasted beyond the shared current.
    for (const [i, offset] of offsets.entries()) {
      const source = (flow.state[i * 4] - 0.5) * width - flow.surface[i * 4];
      assert.ok(Math.abs(source - offset) < 0.01);
    }
  }
});

test("neighbouring water fills the wake after repeated swipes through the same strip", () => {
  const width = 740, height = 420, points = [];
  for (let row = 0; row < 70; row++) {
    const z = 0.59 / (0.19 + 0.92 * (row + 0.5) / 70);
    for (let i = 0; i < 140; i++) {
      points.push(((i + 0.5) / 140 - 0.5) * 2.32 * z, z, i % 2 ? -0.2 : 0.34, row % 5 / 5);
    }
  }
  const flow = createParticleFlow(points);
  const water = createWaterSurface(width, height);
  function step(x, dx) {
    const input = pointer(x, { dx, y: height * 0.53, active: Boolean(dx), dt: 1 / 30 });
    water.advance(input);
    flow.advance(input, width, height, 0, water);
  }
  function count() {
    let total = 0;
    for (let i = 0; i < flow.state.length; i += 4) {
      if (Math.abs(flow.state[i] - 0.5) < 0.22 && Math.abs(flow.state[i + 1] - 0.49) < 0.07) total++;
    }
    return total;
  }
  const initial = count();
  for (let swipe = 0; swipe < 6; swipe++) {
    for (let i = 1; i <= 15; i++) step(70 + 40 * i, 40);
  }
  const released = count();
  for (let i = 0; i < 30; i++) step(670, 0);
  assert.ok(count() > released && count() > initial * 0.75);
  assert.ok(flow.state.every(Number.isFinite) && flow.surface.every(Number.isFinite));
});

test("drawing density scales with water area without an unbounded simulation", () => {
  let last = 0;
  for (const [width, height] of [[1080, 400], [1920, 720], [2560, 850], [3840, 900]]) {
    const { rows, columns, count, size } = particleLayout(width, height, false);
    assert.ok(count >= last && count <= rows * columns * 4);
    assert.ok(Math.abs(count * size * size / (width * height) - 0.18) < 0.001);
    if (width === 1920) assert.ok(count > 2 * last);
    last = count;
  }
  assert.ok(particleLayout(430, 530, true).count > particleLayout(360, 340, true).count);
});

test("portrait full screen adds depth without stretching wave height", () => {
  const inline = particleLayout(390, 615, true);
  const wide = particleLayout(844, 554, false, true);
  const tall = particleLayout(390, 1198, true, true);
  const taller = particleLayout(390, 1370, true, true);
  assert.equal(inline.heightScale, 1);
  assert.equal(wide.heightScale, 1);
  assert.equal(inline.layers, 0);
  assert.equal(wide.layers, 0);
  assert.ok(tall.heightScale * 1198 < 390);
  assert.ok(Math.abs(tall.heightScale * 1198 - taller.heightScale * 1370) < 0.01);
  assert.ok(taller.layers > tall.layers && tall.layers > 0);
});

test("a short push carries a crest to the far edge against the current, then exits", () => {
  for (const [width, height, dir] of [[390, 450, 1], [1920, 720, -1]]) {
    const water = createWaterSurface(width, height, -dir * 0.096);
    const start = dir > 0 ? 0.12 : 0.88;
    const y = height * 0.54;
    const dx = dir * width * 0.15 / 24;
    for (let i = 1; i <= 24; i++) water.advance(pointer(width * start + dx * i, { dx, y }));
    const idle = pointer(0, { active: false, y });
    const peak = () => {
      let max = 0, distance = 0;
      for (let i = 0; i <= 100; i++) {
        const x = width * (dir > 0 ? i : 100 - i) / 100;
        const lift = water.sample(x, y).lift;
        if (lift > max) { max = lift; distance = i; }
      }
      return { distance, max };
    };
    let last = 0;
    for (let i = 0; i < 200 && last < 96; i++) {
      water.advance(idle);
      if (i % 3 !== 0) continue;
      const { distance, max } = peak();
      assert.ok(distance >= last - 1 && max > height * 0.06);
      last = distance;
    }
    assert.ok(last >= 96);
    for (let i = 0; i < 90; i++) water.advance(idle);
    assert.ok(peak().max < height * 0.01);
  }
});

test("brightness and scatter do not change a parcel's response to a diagonal stroke", () => {
  const flow = createParticleFlow([0, 1, -0.5, 0, 0, 1, 0.5, 1]);
  flow.advance(pointer(512, { y: 324, dx: 24, dy: 18 }), 1000, 500);
  assert.ok(flow.state[2] > 0 && Math.abs(flow.state[3] / flow.state[2] - 0.75) < 0.001);
  for (let i = 0; i < 45; i++) flow.advance(pointer(0, { active: false }), 1000, 500);
  assert.deepEqual(flow.state.slice(0, 4), flow.state.slice(4));
  assert.deepEqual(flow.surface.slice(0, 4), flow.surface.slice(4));
});

test("a moving crest survives a resize and keeps its normalized heading", () => {
  const water = createWaterSurface(980, 480);
  for (let i = 1; i <= 12; i++) water.advance(pointer(200 + i * 6, { y: 200 + i * 2, dx: 6, dy: 2 }));
  const idle = pointer(0, { active: false });
  for (let i = 0; i < 10; i++) water.advance(idle);
  const resized = createWaterSurface(1960, 720, 0, 1, water);
  for (let i = 0; i < 24; i++) {
    water.advance(idle);
    resized.advance(idle);
  }
  const [a] = water.fronts, [b] = resized.fronts;
  assert.ok(Math.abs(b.x - 2 * a.x) < 0.01 && Math.abs(b.y - 1.5 * a.y) < 0.01);
  assert.ok(resized.sample(b.x, b.y).lift > 30);
});
