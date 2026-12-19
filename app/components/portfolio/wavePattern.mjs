// All horizontal phases travel with the same current in camera space.
// The wave shape evolves independently through its depth, height and bend.
export default function createWavePattern(random = Math.random) {
  const direction = random() < 0.5 ? -1 : 1;
  const vary = (value, range) => value * (1 + range * (2 * random() - 1));
  const current = -direction * vary(0.096, 0.15);

  function layer(x, z, amplitude, spread = 0.16, modulation = 0) {
    const kx = direction * vary(x, spread);
    const shape = () => [vary(z, spread), vary(amplitude, 0.22)];
    let from = shape(), to = shape();
    let start = 0;
    let duration = vary(18, 0.35);
    const phase = random() * 2 * Math.PI;
    const rate = -kx * current + vary(modulation, 0.2);

    return (time, values, i) => {
      while (time >= start + duration) {
        start += duration;
        duration = vary(18, 0.35);
        from = to;
        to = shape();
      }
      const t = (time - start) / duration;
      const blend = t * t * (3 - 2 * t);
      values[i] = kx;
      values[i + 1] = from[0] + blend * (to[0] - from[0]);
      values[i + 2] = phase + rate * time;
      values[i + 3] = from[1] + blend * (to[1] - from[1]);
    };
  }

  const layers = [
    layer(3.8, 3, 0.072),                  // swell
    layer(6.8, -5.3, 0.045),              // crossing wave
    layer(11, 11, 0.022),                 // ripples
    layer(23, -19, 0.008, 0.10),          // fine detail
    layer(0, 3.9, 0.48, 0.18, -0.34),     // turn local slopes
    layer(18, 61, 1.2, 0.18)              // wind chop
  ];
  const values = new Float32Array(layers.length * 4);
  function sample(time) {
    for (let i = 0; i < layers.length; i++) layers[i](time, values, i * 4);
    return values;
  }
  sample.current = current;
  return sample;
}
