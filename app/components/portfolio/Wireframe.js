import { useEffect, useRef } from "react";

const { sin, cos, exp } = Math;

// World coordinates: x runs across the valley, z points away from the viewer.
// Each peak has a center, a footprint along both axes, and a height.
const peaks = [
  [-1.08, 2.65, 0.36, 0.51, 0.53],
  [-0.55, 2.36, 0.27, 0.52, 0.28],
  [-0.62, 1.55, 0.29, 0.41, 0.19],
  [-0.21, 1.39, 0.19, 0.43, 0.11],
  [0.46, 2.78, 0.26, 0.54, 1.01],
  [1.03, 2.57, 0.27, 0.48, 0.96],
  [0.45, 2.06, 0.21, 0.35, 0.42],
  [0.76, 1.94, 0.29, 0.48, 0.50],
  [0.50, 1.46, 0.24, 0.28, 0.31],
  [0.32, 1.20, 0.17, 0.23, 0.07],
  [-0.21, 0.72, 0.16, 0.19, 0.04],
  [0.30, 0.68, 0.15, 0.15, 0.069]
];

function elevation(x, z) {
  let h = 0;
  for (const [cx, cz, rx, rz, height] of peaks) {
    const dx = (x - cx) / rx;
    const dz = (z - cz) / rz;
    h += height * exp(-dx * dx - dz * dz);
  }
  const folds =
    sin(13 * x + 5 * z) * cos(8 * z - 3 * x) +
    0.48 * sin(26 * x - 12 * z) * cos(19 * z + 5 * x) +
    0.19 * sin(43 * x + 17 * z) * cos(33 * z - 15 * x);
  return h + folds * (0.011 + h * 0.048);
}

function drawWireframe(canvas, theme) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;

  const scale = Math.min(2, 3600 / width);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  const light = theme === "light";
  const compact = width <= 740;
  const step = compact ? 0.026 : 0.015;
  const wire = ctx.createLinearGradient(0, height * 0.27, 0, height);
  wire.addColorStop(0, light ? "#007989" : "#59fcf5");
  wire.addColorStop(0.52, light ? "#008898" : "#26e7f0");
  wire.addColorStop(1, light ? "#2295ab" : "#28bfdf");
  ctx.lineJoin = "round";
  ctx.lineWidth = compact ? 0.73 : 0.97;
  ctx.strokeStyle = wire;
  ctx.fillStyle = light ? "#eaf7fa" : "#071827";

  // Project evenly spaced world samples through the camera. Paint one strip
  // at a time from back to front so nearer slopes cover the hidden wires.
  let previous = null;
  for (let z = 3.55; z >= 0.3; z -= step) {
    const half = Math.ceil(z * 0.5 / step) + 2;
    const row = [];
    const surface = new Path2D();
    const grid = new Path2D();
    for (let i = -half; i <= half; i++) {
      const x = i * step;
      const u = width * (0.5 + x / z);
      const v = height * (0.58 + (0.21 - elevation(x, z)) / z);
      row.push({ u, v });
      surface.lineTo(u, v);
      if (previous) {
        const index = i + (previous.length - 1) / 2;
        const back = previous[index];
        grid.moveTo(u, v);
        grid.lineTo(back.u, back.v);
        if (i < half) grid.lineTo(previous[index + 1].u, previous[index + 1].v);
      }
    }
    if (previous) {
      for (let i = previous.length - 1; i >= 0; i--) {
        surface.lineTo(previous[i].u, previous[i].v);
      }
      ctx.fill(surface);
      ctx.globalAlpha = (light ? 0.75 : 0.88) * Math.min(1, 1.7 / z);
      ctx.stroke(grid);
      ctx.globalAlpha = 1;
    }
    previous = row;
  }
}

export default function Wireframe({ theme }) {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const observer = new ResizeObserver(() => drawWireframe(canvas, theme));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [theme]);

  return <canvas ref={ref} className="wireframe" aria-hidden="true" />;
}
