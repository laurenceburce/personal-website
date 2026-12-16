// Keep the original values as IDs for drag-and-drop and saved sketch links.
// Use identical geometry for the picker, page overlay and downloaded image.
const shapes = {
  "★": { name: "star", d: "M12 2l3 6.5 7 1-5 5 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5-5 7-1z" },
  "✓": { name: "check", d: "M3 12l6 6L21 5" },
  "!": { name: "exclamation mark", d: "M12 3v11m0 5v1" },
  "?": { name: "question mark", d: "M6.5 8a5.5 5.5 0 1 1 9 4.2C13 14 12 14 12 16m0 4v.5" },
  "\u2764\ufe0e": { name: "heart", d: "M12 21C9 18 2 13.5 2 8a5.5 5.5 0 0 1 10-3 5.5 5.5 0 0 1 10 3c0 5.5-7 10-10 13Z" },
  "→": { name: "arrow", d: "M2 12h20m-8-8 8 8-8 8" },
  "◆": { name: "diamond", d: "M12 2l10 10-10 10L2 12z" },
  "●": { name: "circle", d: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18Z" }
};

export const STICKERS = Object.keys(shapes);

export function stickerName(value) {
  return shapes[value]?.name || value;
}

export function StickerIcon({ value }) {
  if (!shapes[value]) return value;
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={shapes[value].d} />
    </svg>
  );
}

export function drawSticker(context, item, scale) {
  const shape = shapes[item.value];
  context.save();
  context.translate(item.x * scale, item.y * scale);
  const size = item.size * scale;
  const color = item.color || "#f8fafc";
  if (shape) {
    context.scale(size / 24, size / 24);
    context.translate(-12, -12);
    context.strokeStyle = color;
    context.lineWidth = 2.4;
    context.lineCap = context.lineJoin = "round";
    context.stroke(new Path2D(shape.d));
  } else {
    // Preserve custom text dropped onto the sketch.
    context.font = `${size}px sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillStyle = color;
    context.fillText(item.value, 0, 0);
  }
  context.restore();
}
