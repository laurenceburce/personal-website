// Estimate crowding over patches containing about a hundred particles.
// A pressure gradient between patches moves water into the wake of a stroke.
// Only the amount of water at each depth matters, never its original outline.
export default function createParticlePressure(state, width, height) {
  const size = Math.sqrt(width * height * 100 / (state.length / 4));
  const cols = Math.round(width / size), rows = Math.round(height / size);
  if (cols < 2 || rows < 2) return null;
  const stride = cols + 1;
  const count = new Float32Array(stride * (rows + 1));
  const dx = new Float32Array(count.length), dy = new Float32Array(count.length);
  let pressure = new Float32Array(count.length), next = new Float32Array(count.length);
  const rest = new Float32Array(rows);
  const xScale = cols / 1.16, yScale = rows / 0.92;

  // The initial scatter can extend slightly past a seam before its first wrap.
  const column = u => Math.min(cols - 1, Math.max(0, Math.floor((u + 0.08) * xScale)));
  const row = depth => Math.min(rows - 1, Math.max(0, Math.floor((depth - 0.19) * yScale)));

  // The initial scatter deliberately samples distant water more densely.
  for (let i = 1; i < state.length; i += 4) {
    rest[row(state[i])] += 1 / cols;
  }

  function update(dt) {
    count.fill(0);
    for (let i = 0; i < state.length; i += 4) {
      count[row(state[i + 1]) * stride + column(state[i])]++;
    }
    // Ignore small variations in the scatter and bound the response to a pileup.
    const step = Math.min(0.65, 10 * dt);
    for (let y = 0; y < rows; y++) {
      for (let k = y * stride; k < y * stride + cols; k++) {
        const excess = count[k] / Math.max(1, rest[y]) - 1;
        count[k] = Math.sign(excess) * Math.min(6, Math.max(0, Math.abs(excess) - 0.10));
      }
    }
    // Solve for pressure with Jacobi iterations on this small grid.
    // Adjacent empty patches have the same count, so a single difference
    // cannot carry water through a wide wake. The sides wrap like the flow.
    pressure.fill(0);
    for (let pass = 0; pass < 28; pass++) {
      for (let y = 0; y < rows; y++) {
        const start = y * stride;
        const top = Math.max(0, y - 1) * stride, bottom = Math.min(rows - 1, y + 1) * stride;
        for (let x = 0; x < cols; x++) {
          const k = start + x;
          const left = x === 0 ? k + cols - 1 : k - 1;
          const right = x === cols - 1 ? start : k + 1;
          next[k] = (pressure[top + x] + pressure[bottom + x] + pressure[left] + pressure[right] + count[k]) * 0.25;
        }
      }
      const temp = pressure;
      pressure = next;
      next = temp;
    }
    // Average the two adjacent face gradients at each corner.
    for (let y = 0; y <= rows; y++) {
      const top = Math.max(0, y - 1) * stride, bottom = Math.min(rows - 1, y) * stride;
      for (let x = 0; x <= cols; x++) {
        const left = x === 0 ? cols - 1 : x - 1, right = x === cols ? 0 : x;
        const a = pressure[top + left], b = pressure[top + right];
        const c = pressure[bottom + left], d = pressure[bottom + right];
        dx[y * stride + x] = step * Math.max(-2, Math.min(2, (a - b + c - d) / 2)) / xScale;
        dy[y * stride + x] = step * Math.max(-2, Math.min(2, (a - c + b - d) / 2)) / yScale;
      }
    }
  }

  function interpolate(values, k, u, v) {
    const top = values[k] + u * (values[k + 1] - values[k]);
    const bottom = values[k + stride] + u * (values[k + stride + 1] - values[k + stride]);
    return top + v * (bottom - top);
  }

  const shift = { x: 0, y: 0 };
  function sample(u, depth) {
    const x = (u + 0.08) * xScale, y = (depth - 0.19) * yScale;
    const i = column(u), j = row(depth), k = j * stride + i;
    shift.x = interpolate(dx, k, x - i, y - j);
    shift.y = interpolate(dy, k, x - i, y - j);
    return shift;
  }

  return { update, sample };
}
