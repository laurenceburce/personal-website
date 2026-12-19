// Keep the simulation bounded. On larger canvases the GPU draws additional
// grains of foam around each moving parcel, all sharing that parcel's motion.
export function particleLayout(width, height, compact) {
  const rows = compact ? 96 : 144;
  const columns = compact ? 228 : 512;
  const parcels = rows * columns;
  const target = Math.ceil(width * height * (compact ? 0.135 : 0.18));
  const count = Math.max(1, Math.min(target, 4 * parcels));
  // Above the draw budget, scale sprite area by the remaining density ratio.
  const size = Math.sqrt(Math.max(1, target / count));
  return { rows, columns, count, size };
}
