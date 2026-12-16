import { useEffect, useRef } from "react";

const TAU = Math.PI * 2;
const { sin, cos } = Math;

function drawWireframe(canvas, theme) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  // Project a bundle of strands wrapped around a trefoil. Each strand winds
  // three times around the core as it makes two turns around the center.
  const compact = canvas.clientWidth < 400;
  const strands = compact ? 34 : 56;
  const size = Math.min(1800, Math.round(canvas.clientWidth * 2.5));
  canvas.width = canvas.height = size;
  ctx.translate(size / 2, size / 2);
  ctx.scale(size / 501, size / 501);
  ctx.rotate(-0.29);

  const light = theme === "light";
  const colors = light
    ? ["#4137b4", "#4f67d9", "#7041c5", "#4835c2", "#3568ca"]
    : ["#4b75f9", "#96cfff", "#b1a2ff", "#956bff", "#81afff", "#a06cff"];
  const gradient = ctx.createLinearGradient(-174, -167, 165, 129);
  colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
  ctx.strokeStyle = gradient;
  ctx.lineWidth = compact ? 1.4 : 1;
  ctx.globalCompositeOperation = light ? "source-over" : "lighter";

  for (let i = 0; i < strands; i++) {
    const phase = TAU * i / strands;
    ctx.beginPath();
    for (let j = 0; j < 480; j++) {
      const a = TAU * j / 480;
      const radius = 145 + 52 * cos(3 * a + 1.1) + 45 * cos(3 * a + phase);
      const depth = 70 * sin(3 * a + 1.1) + 45 * sin(3 * a + phase);
      ctx.lineTo(radius * cos(2 * a), radius * sin(2 * a) * 0.9 - depth * 0.44);
    }
    ctx.closePath();
    ctx.globalAlpha = (light ? 0.53 : 0.43) + 0.26 * cos(phase);
    ctx.stroke();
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
