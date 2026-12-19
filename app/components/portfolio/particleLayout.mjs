// Keep the simulation bounded. On larger canvases the GPU draws additional
// grains of foam around each moving parcel, all sharing that parcel's motion.
export function particleLayout(width, height, compact, expanded = false) {
  const rows = compact ? 96 : 144;
  const columns = compact ? 228 : 512;
  const parcels = rows * columns;
  const target = Math.ceil(width * height * (compact ? 0.135 : 0.18));
  const count = Math.max(1, Math.min(target, 4 * parcels));
  // Above the draw budget, scale sprite area by the remaining density ratio.
  const size = Math.sqrt(Math.max(1, target / count));
  // Show more water in tall viewers. Limit the projected height of a wave
  // by screen width and use the extra vertical space for more depth.
  const heightScale = expanded && width && height ? Math.min(1, 0.86 * width / height) : 1;
  const layers = Math.min(12, 3.4 * (1 / heightScale - 1));
  return { rows, columns, count, size, heightScale, layers };
}

// Contact is measured in CSS pixels, independent of resolution and canvas
// height. The same finger covers the same patch when the viewer opens.
export function strokeRadius(width, pressed = false) {
  return Math.min(72, width * 0.105) * (pressed ? 1.16 : 1);
}
