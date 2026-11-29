const TAU = Math.PI * 2;

function fixed(value) {
  return (Object.is(value, -0) ? 0 : value).toFixed(3);
}

function spiralTurns(radius, toolDiameter, depth, step) {
  return Math.max(1, Math.ceil(radius / (toolDiameter * .45)), Math.ceil(depth / step));
}

export function buildHelicalHoleToolpath({ holes, tool, depth, stepdown, safeZ, feed, plunge, rpm }) {
  if (!Array.isArray(holes) || !holes.length) throw new Error('Select one or more visible circle vectors first.');
  if (!tool || !Number.isFinite(tool.diameter) || tool.diameter <= 0) throw new Error('Choose a valid end mill.');
  if (![depth, stepdown, safeZ, feed, plunge, rpm].every(Number.isFinite) ||
      depth <= 0 || stepdown <= 0 || safeZ <= 0 || feed <= 0 || plunge <= 0 || rpm <= 0) {
    throw new Error('Enter positive values for depth, spiral step depth, safe Z, feed, plunge and spindle RPM.');
  }

  for (const [index, hole] of holes.entries()) {
    if (![hole?.cx, hole?.cy, hole?.r].every(Number.isFinite) || hole.r <= 0) {
      throw new Error(`Hole ${index + 1} does not have valid circle geometry.`);
    }
    if (hole.r * 2 <= tool.diameter + 1e-6) {
      throw new Error(`Hole ${index + 1} must be larger than the selected ${tool.diameter.toFixed(3)} mm end mill.`);
    }
  }

  const step = Math.min(stepdown, depth);
  const totalPoints = holes.reduce((total, hole) => {
    const radius = hole.r - tool.diameter / 2;
    const turns = spiralTurns(radius, tool.diameter, depth, step);
    const segmentsPerTurn = Math.max(24, Math.min(180, Math.ceil(TAU * radius / 2)));
    return total + turns * segmentsPerTurn;
  }, 0);
  if (totalPoints > 200000) throw new Error('Spiral milling would create more than 200,000 motion segments. Increase the pass depth or choose a larger end mill.');

  const lines = [
    '(Carve Studio helical hole milling)',
    `(End mill ${tool.diameter.toFixed(3)} mm; circle vectors define finished hole diameter.)`,
    `(Spiral ramp clears from the center outward; maximum Z advance ${step.toFixed(3)} mm per revolution.)`,
    'G21 G90 G17 G94',
    `G0 Z${fixed(safeZ)}`,
    `M3 S${Math.round(rpm)}`
  ];
  const paths = [];
  let maximumTurns = 0;

  for (const [index, hole] of holes.entries()) {
    const radius = hole.r - tool.diameter / 2;
    const turns = spiralTurns(radius, tool.diameter, depth, step);
    maximumTurns = Math.max(maximumTurns, turns);
    const segmentsPerTurn = Math.max(24, Math.min(180, Math.ceil(TAU * radius / 2)));
    const pointCount = turns * segmentsPerTurn;
    const spiral = [{ x: hole.cx, y: hole.cy }];

    lines.push(
      `(Hole ${index + 1}: finished diameter ${(hole.r * 2).toFixed(3)} mm; cutter-center radius ${radius.toFixed(3)} mm.)`,
      `G0 X${fixed(hole.cx)} Y${fixed(hole.cy)}`,
      'G0 Z0.000'
    );

    for (let pointIndex = 1; pointIndex <= pointCount; pointIndex++) {
      const t = pointIndex / pointCount;
      const angle = TAU * turns * t;
      const currentRadius = radius * t;
      const x = hole.cx + currentRadius * Math.cos(angle);
      const y = hole.cy + currentRadius * Math.sin(angle);
      const z = -depth * t;
      spiral.push({ x, y });
      lines.push(`G1 X${fixed(x)} Y${fixed(y)} Z${fixed(z)} F${feed.toFixed(1)}`);
    }

    // Finish the wall with a full circle at final depth after the spiral ramp.
    lines.push(`G3 X${fixed(hole.cx + radius)} Y${fixed(hole.cy)} I${fixed(-radius)} J0.000 F${feed.toFixed(1)}`);
    lines.push(`G0 Z${fixed(safeZ)}`);
    const finishRing = Array.from({ length: segmentsPerTurn + 1 }, (_, pointIndex) => {
      const angle = TAU * pointIndex / segmentsPerTurn;
      return { x: hole.cx + radius * Math.cos(angle), y: hole.cy + radius * Math.sin(angle) };
    });
    paths.push(spiral, finishRing);
  }

  lines.push('M5', 'M30');
  return { gcode: lines.join('\n') + '\n', paths, turns: maximumTurns };
}
