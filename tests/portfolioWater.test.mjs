import assert from "node:assert/strict";
import test from "node:test";
import createWaterSurface from "../app/components/portfolio/waterSurface.mjs";

const pointer = (x, overrides) => ({
  active: true, strength: 1, radius: 165, x, y: 175, dt: 1 / 60, ...overrides
});

function sweep(fps, direction = 1) {
  const water = createWaterSurface(1280, 434);
  for (let frame = 0; frame <= fps; frame++) {
    const x = 600 + direction * 360 * (frame / fps - 1);
    water.advance(pointer(x, { dt: 1 / fps }));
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
    for (let i = 0; i < 180; i++) water.advance(pointer(600, { active: false }));
    assert.ok(water.lift.every(value => Math.abs(value) < 0.2));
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

test("holding the pointer creates a shallow depression and resetting clears all motion", () => {
  const water = createWaterSurface(390, 448);
  for (let i = 0; i < 90; i++) water.advance(pointer(200, { radius: 205 }));
  assert.ok(water.lift.some(v => v < -2));
  assert.ok(water.lift.every(v => Math.abs(v) < 25));
  water.advance(pointer(200, { active: false, strength: 0, dt: 0 }));
  assert.ok(water.lift.every(v => v === 0));
  assert.equal(water.advance(pointer(0, { active: false, strength: 0 })), false);
});
