// Each layer travels at its own pace while its direction, spacing and height
// ease toward new random values. Only the six uniforms change between frames.
export default function createWavePattern(random = Math.random) {
  const direction = random() < 0.5 ? -1 : 1;
  const vary = (value, range) => value * (1 + range * (2 * random() - 1));

  function layer(x, z, speed, amplitude, spread = 0.25) {
    const shape = () => [direction * vary(x, spread), vary(z, spread), vary(amplitude, 0.15)];
    let from = shape(), to = shape();
    let start = 0;
    let duration = vary(18, 0.35);
    const phase = random() * 2 * Math.PI;
    const rate = vary(speed, 0.3);

    return (time, values, i) => {
      while (time >= start + duration) {
        start += duration;
        duration = vary(18, 0.35);
        from = to;
        to = shape();
      }
      const t = (time - start) / duration;
      const blend = t * t * (3 - 2 * t);
      values[i] = from[0] + blend * (to[0] - from[0]);
      values[i + 1] = from[1] + blend * (to[1] - from[1]);
      values[i + 2] = phase + rate * time;
      values[i + 3] = from[2] + blend * (to[2] - from[2]);
    };
  }

  const layers = [
    layer(3.8, 3, 0.38, 0.072),         // swell
    layer(6.8, -5.3, 0.61, 0.045),     // crossing wave
    layer(11, 11, 1.1, 0.022),         // ripples
    layer(23, -19, 1, 0.008, 0.12),    // fine detail
    layer(0, 3.9, -0.43, 0.48),        // bend the swell
    layer(0, 73, -0.65, 1.7, 0.025)    // highlights
  ];
  const values = new Float32Array(layers.length * 4);
  return time => {
    for (let i = 0; i < layers.length; i++) layers[i](time, values, i * 4);
    return values;
  };
}
