const TAU = Math.PI * 2;

function fixed(value) {
  return (Object.is(value, -0) ? 0 : value).toFixed(3);
}

function spiralTurns(radius, toolDiameter, depth, step) {
  return Math.max(1, Math.ceil(radius / (toolDiameter * .45)), Math.ceil(depth / step));
}

function holeRadii(hole) {
  if (hole?.kind === 'ellipse') return { rx: Number(hole.rx), ry: Number(hole.ry), oval: true };
  const radius = Number(hole?.r);
  return { rx: radius, ry: radius, oval: false };
}

function insetEllipsePoint(rx, ry, toolRadius, angle) {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const nx = cos / rx, ny = sin / ry, normalLength = Math.hypot(nx, ny);
  return { x: rx * cos - toolRadius * nx / normalLength, y: ry * sin - toolRadius * ny / normalLength };
}

function ellipseCircumference(rx, ry) {
  const sum = rx + ry;
  return Math.PI * (3 * sum - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
}

export function buildHelicalHoleToolpath({ holes, tool, depth, stepdown, safeZ, feed, plunge, rpm }) {
  if (!Array.isArray(holes) || !holes.length) throw new Error('Select one or more visible circle or oval vectors first.');
  if (!tool || !Number.isFinite(tool.diameter) || tool.diameter <= 0) throw new Error('Choose a valid end mill.');
  if (![depth, stepdown, safeZ, feed, plunge, rpm].every(Number.isFinite) ||
      depth <= 0 || stepdown <= 0 || safeZ <= 0 || feed <= 0 || plunge <= 0 || rpm <= 0) {
    throw new Error('Enter positive values for depth, spiral step depth, safe Z, feed, plunge and spindle RPM.');
  }

  const radii = holes.map((hole, index) => {
    const { rx, ry, oval } = holeRadii(hole);
    if (![hole?.cx, hole?.cy, rx, ry].every(Number.isFinite) || rx <= 0 || ry <= 0) {
      throw new Error(`Hole ${index + 1} does not have valid circle or oval geometry.`);
    }
    if (Math.min(rx, ry) * 2 <= tool.diameter + 1e-6) {
      throw new Error(`Hole ${index + 1} must be wider than the selected ${tool.diameter.toFixed(3)} mm end mill on both axes.`);
    }
    return { rx, ry, oval };
  });

  const step = Math.min(stepdown, depth);
  const geometry = holes.map((hole, index) => {
    const { rx, ry, oval } = radii[index];
    const maxRadius = Math.max(rx, ry) - tool.diameter / 2;
    const turns = spiralTurns(maxRadius, tool.diameter, depth, step);
    const segmentsPerTurn = Math.max(24, Math.min(180, Math.ceil(ellipseCircumference(rx, ry) / 2)));
    return { rx, ry, oval, turns, segmentsPerTurn };
  });
  const totalPoints = geometry.reduce((total, hole) => total + hole.turns * hole.segmentsPerTurn, 0);
  if (totalPoints > 200000) throw new Error('Spiral milling would create more than 200,000 motion segments. Increase the pass depth or choose a larger end mill.');

  const lines = [
    '(Carve Studio helical hole milling)',
    `(End mill ${tool.diameter.toFixed(3)} mm; circle and oval vectors define the finished hole shape.)`,
    `(Spiral ramp clears from the center outward; maximum Z advance ${step.toFixed(3)} mm per revolution.)`,
    'G21 G90 G17 G94',
    `G0 Z${fixed(safeZ)}`,
    `M3 S${Math.round(rpm)}`
  ];
  const paths = [];
  let maximumTurns = 0;

  for (const [index, hole] of holes.entries()) {
    const { rx, ry, oval, turns, segmentsPerTurn } = geometry[index];
    const toolRadius = tool.diameter / 2;
    const maxRadius = Math.max(rx, ry) - toolRadius;
    maximumTurns = Math.max(maximumTurns, turns);
    const pointCount = turns * segmentsPerTurn;
    const spiral = [{ x: hole.cx, y: hole.cy }];

    lines.push(
      `(Hole ${index + 1}: ${oval ? 'oval' : 'circle'} ${(rx * 2).toFixed(3)} x ${(ry * 2).toFixed(3)} mm; end-mill centerline inset ${toolRadius.toFixed(3)} mm.)`,
      `G0 X${fixed(hole.cx)} Y${fixed(hole.cy)}`,
      'G0 Z0.000'
    );

    for (let pointIndex = 1; pointIndex <= pointCount; pointIndex++) {
      const t = pointIndex / pointCount;
      const angle = TAU * turns * t;
      const boundary = insetEllipsePoint(rx, ry, toolRadius, angle);
      const x = hole.cx + boundary.x * t;
      const y = hole.cy + boundary.y * t;
      const z = -depth * t;
      spiral.push({ x, y });
      lines.push(`G1 X${fixed(x)} Y${fixed(y)} Z${fixed(z)} F${feed.toFixed(1)}`);
    }

    lines.push(`G0 Z${fixed(safeZ)}`);
    const finishRing = Array.from({ length: segmentsPerTurn + 1 }, (_, pointIndex) => {
      const angle = TAU * pointIndex / segmentsPerTurn;
      const point = insetEllipsePoint(rx, ry, toolRadius, angle);
      return { x: hole.cx + point.x, y: hole.cy + point.y };
    });
    // Finish the circular wall with an arc; approximate oval walls with short linear moves.
    if (!oval) lines.splice(lines.length - 1, 0, `G3 X${fixed(hole.cx + maxRadius)} Y${fixed(hole.cy)} I${fixed(-maxRadius)} J0.000 F${feed.toFixed(1)}`);
    else for (const point of finishRing.slice(1)) lines.splice(lines.length - 1, 0, `G1 X${fixed(point.x)} Y${fixed(point.y)} F${feed.toFixed(1)}`);
    paths.push(spiral, finishRing);
  }

  lines.push('M5', 'M30');
  return { gcode: lines.join('\n') + '\n', paths, turns: maximumTurns };
}
