export const EDGE_BEAD_STATIONS = Object.freeze({
  channelEnd: 0.18,
  crest: 0.48,
  drop: 0.82,
  channelDepth: 0.12
});

export function edgeProfileDepth(style, t, height, width) {
  const u = Math.max(0, Math.min(1, t));

  if (style === 'chamfer') return height * u;
  if (style === 'custom') return height;
  // Roundover has its circle center one radius below the stock surface at
  // the edge. Cove has its center on the stock surface, one radius to the
  // selected side of the edge.
  if (style === 'cove') return height * Math.sqrt(Math.max(0, 1 - (1 - u) ** 2));
  if (style === 'roundover') return height * (1 - Math.sqrt(Math.max(0, 1 - u ** 2)));
  return height * u;
}

export function edgeProfileOffsets(width, step, style) {
  const offsets = [];
  for (let offset = 0; offset < width - 1e-6 && offsets.length < 180; offset += step) offsets.push(offset);
  if (!offsets.length || offsets.at(-1) < width - 1e-6) offsets.push(width);

  return [...new Set(offsets.map(offset => Number(offset.toFixed(6))))].sort((a, b) => a - b);
}

export function edgeProfileSlope(style, offset, height, width) {
  if (!(width > 0)) return 0;
  const t = Math.max(0, Math.min(1, offset / width));
  if (style === 'chamfer' || style === 'custom') return style === 'chamfer' ? height / width : 0;
  if (style === 'cove') {
    const root = Math.sqrt(Math.max(1e-12, 1 - (1 - t) ** 2));
    return height * (1 - t) / (width * root);
  }
  const root = Math.sqrt(Math.max(1e-12, 1 - t ** 2));
  return height * t / (width * root);
}

export function edgeProfileRoughDepth(style, offset, height, width, toolDiameter) {
  if (!(width > 0) || !(toolDiameter > 0)) {
    return edgeProfileDepth(style, offset / width, height, width);
  }
  const start = Math.max(0, offset);
  const end = Math.min(width, offset + toolDiameter);
  if (end <= start) return edgeProfileDepth(style, offset / width, height, width);
  const count = Math.max(1, Math.ceil((end - start) / 0.05));
  let depth = Infinity;
  for (let index = 0; index <= count; index++) {
    const position = start + (end - start) * index / count;
    depth = Math.min(depth, edgeProfileDepth(style, position / width, height, width));
  }
  return depth;
}
