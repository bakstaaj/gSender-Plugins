import {selectCutPreviewJobs, simulateCut} from './cut-simulation.js';
import {edgeProfileDepth} from './edge-forming-profile.js';

const rgb = (r, g, b) => (255 << 24) | (b << 16) | (g << 8) | r;
function drawProfileInset(ctx, viewWidth, profile) {
  if (!profile) return;
  const names = {'roundover':'Roundover','cove':'Cove','chamfer':'Chamfer','custom':'Square channel'};
  const cardWidth = Math.min(258, viewWidth * .34), cardHeight = 166, cardX = viewWidth - cardWidth - 14, cardY = 14;
  ctx.fillStyle = '#fff'; ctx.strokeStyle = '#d5dee7'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.roundRect(cardX, cardY, cardWidth, cardHeight, 8); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#243144'; ctx.font = '700 12px Segoe UI, sans-serif';
  ctx.fillText((names[profile.style] || 'Edge') + ' profile', cardX + 12, cardY + 19);
  const graphLeft = cardX + 12, graphRight = cardX + cardWidth - 12;
  const graphTop = cardY + 42, graphBottom = cardY + 132;
  const width = Math.max(.1, Number(profile.width) || 8), height = Math.max(.1, Number(profile.height) || 8);
  // Use one pixel scale per millimeter so the labeled width and height are
  // shown on the correct axes and the finished edge is not stretched.
  const pixelsPerMm = Math.min((graphRight - graphLeft) / width, (graphBottom - graphTop) / height);
  const shapeWidth = width * pixelsPerMm, shapeHeight = height * pixelsPerMm;
  const shapeLeft = graphLeft, surfaceY = graphTop + (graphBottom - graphTop - shapeHeight) / 2;
  const shapeBottom = surfaceY + shapeHeight;
  if (profile.style === 'custom') {
    // Draw one open rectangular channel at the requested full width and depth.
    // The tan block is remaining stock; white is material removed by the cut.
    const pixelsPerMm = Math.min((graphRight - graphLeft) / (2.2 * width), (graphBottom - graphTop) / (1.7 * height));
    const channelWidth = width * pixelsPerMm, channelDepth = height * pixelsPerMm;
    const stockWidth = 2.2 * channelWidth, stockDepth = 1.55 * channelDepth;
    const stockLeft = graphLeft + (graphRight - graphLeft - stockWidth) / 2;
    const stockTop = graphTop + (graphBottom - graphTop - stockDepth) / 2;
    const stockRight = stockLeft + stockWidth, stockBottom = stockTop + stockDepth;
    const channelLeft = stockLeft + (stockWidth - channelWidth) / 2;
    const channelRight = channelLeft + channelWidth, channelBottom = stockTop + channelDepth;
    ctx.fillStyle = '#ead2b2'; ctx.fillRect(stockLeft, stockTop, stockWidth, stockDepth);
    ctx.fillStyle = '#fff'; ctx.fillRect(channelLeft, stockTop - 1, channelWidth, channelDepth + 1);
    ctx.strokeStyle = '#b69b7a'; ctx.lineWidth = 1; ctx.strokeRect(stockLeft, stockTop, stockWidth, stockDepth);
    ctx.strokeStyle = '#14785f'; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.moveTo(stockLeft, stockTop); ctx.lineTo(channelLeft, stockTop); ctx.lineTo(channelLeft, channelBottom); ctx.lineTo(channelRight, channelBottom); ctx.lineTo(channelRight, stockTop); ctx.lineTo(stockRight, stockTop); ctx.stroke();
    ctx.fillStyle = '#536377'; ctx.font = '10px Segoe UI, sans-serif';
    ctx.fillText(width.toFixed(1) + ' mm wide � ' + height.toFixed(1) + ' mm deep', cardX + 12, cardY + 153);
    return;
  }
  const pointAt = index => {
    const u = index / 160;
    return [shapeLeft + u * shapeWidth, surfaceY + edgeProfileDepth(profile.style, u, height, width) * pixelsPerMm];
  };
  // Remaining stock is to the left of the finished profile. The white area
  // to its right is the removed material; no roughing-pass terraces are drawn.
  ctx.beginPath(); ctx.moveTo(graphLeft, surfaceY); ctx.lineTo(shapeLeft, surfaceY);
  for (let index = 0; index <= 160; index++) ctx.lineTo(...pointAt(index));
  ctx.lineTo(graphLeft, shapeBottom); ctx.closePath();
  ctx.fillStyle = '#ead2b2'; ctx.fill();
  ctx.strokeStyle = '#b69b7a'; ctx.lineWidth = 1; ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(...pointAt(0));
  for (let index = 1; index <= 160; index++) ctx.lineTo(...pointAt(index));
  ctx.strokeStyle = '#14785f'; ctx.lineWidth = 2.2; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
  ctx.strokeStyle = '#7a8793'; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
  ctx.beginPath(); ctx.moveTo(graphLeft, surfaceY); ctx.lineTo(graphRight, surfaceY); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = '#536377'; ctx.font = '10px Segoe UI, sans-serif';
  ctx.fillText(profile.style === 'roundover' || profile.style === 'cove'
    ? 'R ' + width.toFixed(1) + ' mm' : width.toFixed(1) + ' mm wide × ' + height.toFixed(1) + ' mm deep', cardX + 12, cardY + 153);
}

function applyEdgeChannel(grid, profile) {
  if (!profile?.rings?.length || !(profile.width > 0) || !(profile.height > 0)) return;
  const {columns, rows, cellWidth, cellHeight, depths, thickness} = grid;
  // Classify all contours together. Per-ring side checks can cut both sides
  // of nested contours, making the ISO channel appear to straddle the edge.
  const insideShape = (x, y) => {
    let inside = false;
    for (const ring of profile.rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i], b = ring[j];
        const ax = Array.isArray(a) ? a[0] : a.x, ay = Array.isArray(a) ? a[1] : a.y;
        const bx = Array.isArray(b) ? b[0] : b.x, by = Array.isArray(b) ? b[1] : b.y;
        if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
      }
    }
    return inside;
  };
  const distanceToShape = (x, y) => {
    let best = Infinity;
    for (const ring of profile.rings) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        const ax = Array.isArray(a) ? a[0] : a.x, ay = Array.isArray(a) ? a[1] : a.y;
        const bx = Array.isArray(b) ? b[0] : b.x, by = Array.isArray(b) ? b[1] : b.y;
        const dx = bx - ax, dy = by - ay, length2 = dx * dx + dy * dy;
        const t = length2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length2)) : 0;
        best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
      }
    }
    return best;
  };
  const validRings = profile.rings.filter(ring => ring.length >= 3);
  if (!validRings.length) return;
  const points = validRings.flat();
  const xs = points.map(point => Array.isArray(point) ? point[0] : point.x);
  const ys = points.map(point => Array.isArray(point) ? point[1] : point.y);
  const firstCol = Math.max(0, Math.floor((Math.min(...xs) - profile.width) / cellWidth));
  const lastCol = Math.min(columns - 1, Math.ceil((Math.max(...xs) + profile.width) / cellWidth));
  const firstRow = Math.max(0, Math.floor((Math.min(...ys) - profile.width) / cellHeight));
  const lastRow = Math.min(rows - 1, Math.ceil((Math.max(...ys) + profile.width) / cellHeight));
  const depth = Math.min(thickness, profile.height);
  for (let row = firstRow; row <= lastRow; row++) {
    const y = (row + .5) * cellHeight;
    for (let col = firstCol; col <= lastCol; col++) {
      const x = (col + .5) * cellWidth;
      if (distanceToShape(x, y) > profile.width) continue;
      // Extend from the edge strictly to the chosen side, never centered on it.
      if ((profile.side === 'inside') !== insideShape(x, y)) continue;
      const index = row * columns + col;
      depths[index] = Math.max(depths[index], depth);
    }
  }
}
function drawStock(canvas, grid, angled, profile = null) {
  const {width, height, thickness, columns, rows, cellWidth, cellHeight, depths} = grid;
  const {width: viewWidth, height: viewHeight} = canvas.getBoundingClientRect();
  if (!viewWidth || !viewHeight) return;
  const ratio = Math.min(2, window.devicePixelRatio || 1, 1440 / viewWidth);
  const w = Math.round(viewWidth * ratio), h = Math.round(viewHeight * ratio);
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(w, h);
  const pixels = new Uint32Array(image.data.buffer);

  const shear = angled ? .36 : 0, tilt = angled ? .60 : 1, vertical = angled ? .82 : 0;
  const spanX = width + shear * height, spanY = tilt * height + vertical * thickness;
  const scale = Math.min(w * .88 / spanX, h * .83 / spanY);
  const offsetX = (w - spanX * scale) / 2, offsetY = (h - spanY * scale) / 2;
  const depthAt = (col, row) => depths[row * columns + col];
  const brush = (left, right, top, bottom, color) => {
    for (let y = Math.max(0, top); y < Math.min(h, bottom); y++) {
      pixels.fill(color, y * w + left, y * w + right);
    }
  };

  // Draw columns from the far edge forward. Uncut foreground columns occlude deeper surfaces.
  for (let row = rows - 1; row >= 0; row--) {
    const y = (rows - row - 1) * cellHeight;
    const rowX = offsetX + y * shear * scale, rowY = offsetY + y * tilt * scale;
    const rowHeight = Math.max(1, tilt * cellHeight * scale);
    for (let col = columns - 1; col >= 0; col--) {
      const depth = depthAt(col, row);
      if (depth >= thickness - .0005) continue;
      const x = col * cellWidth;
      const left = Math.floor(rowX + x * scale);
      const right = Math.ceil(rowX + (x + cellWidth + shear * cellHeight) * scale);
      const top = rowY + depth * vertical * scale;
      const bottom = Math.ceil(rowY + thickness * vertical * scale + rowHeight);
      const grain = 3 * Math.sin(y * .64 + .8 * Math.sin(x * .027)) + 1.7 * Math.sin(y * 2.2 + x * .019);
      const dx = (depthAt(Math.min(col + 1, columns - 1), row) - depthAt(Math.max(col - 1, 0), row)) / (2 * cellWidth);
      const dy = (depthAt(col, Math.min(row + 1, rows - 1)) - depthAt(col, Math.max(row - 1, 0))) / (2 * cellHeight);
      const light = (dx * .37 - dy * .58 + .73) / Math.hypot(dx, dy, 1);
      const shadow = Math.max(0, Math.min(1, light / .73));
      const base = .55 + .45 * shadow - .28 * depth / thickness;
      if (angled) brush(left, right, Math.floor(top), bottom, rgb(138 + grain * 2, 99 + grain, 61 + grain));
      brush(left, right, Math.floor(top), Math.ceil(top + rowHeight), rgb(231 * base + grain, 194 * base + grain, 145 * base + grain));
    }
  }
  ctx.putImageData(image, 0, 0);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  drawProfileInset(ctx, viewWidth, profile);
}

export function setupCutPreview(readStock, readJobs, readEdgeProfile = () => null) {
  const dialog = document.getElementById('cut-preview-dialog');
  const canvas = document.getElementById('cut-preview-canvas');
  const status = document.getElementById('cut-preview-status');
  const stockLabel = document.getElementById('cut-preview-stock');
  const operation = document.getElementById('cut-preview-operation');
  const views = [...dialog.querySelectorAll('[data-cut-view]')];
  let angled = true, model, edgeProfileData = null, request = 0;

  function draw() {
    if (!dialog.open) return;
    if (model) drawStock(canvas, model, angled, edgeProfileData);
  }

  async function update() {
    const item = ++request;
    const stock = readStock();
    const {jobs, clearance, missingClearance} = selectCutPreviewJobs(readJobs(), operation.value);
    const edgeJobs = jobs.filter(job => job.operation === 'edge-forming-rough' || job.operation === 'edge-forming-finish');
    const edgeJob = edgeJobs.find(job => job.operation === 'edge-forming-finish') || edgeJobs[0];
    edgeProfileData = edgeJob ? readEdgeProfile(edgeJob) : null;
    // When an edge-forming path is selected, keep the rest of the project's
    // cuts in the main stock view so the inset adds context instead of replacing
    // the full model with a blank stock block.
    const jobsToSimulate = edgeJob ? readJobs() : jobs;
    const simulatedJobs = jobsToSimulate.filter(job => job.operation !== 'edge-forming-rough' && job.operation !== 'edge-forming-finish');
    model = null;
    const context = canvas.getContext('2d');
    context.clearRect(0, 0, canvas.width, canvas.height);
    status.textContent = 'Calculating cut preview…';
    canvas.setAttribute('aria-busy', 'true');
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (item !== request) return;
    try {
      const result = await simulateCut(stock, simulatedJobs, () => item !== request);
      if (item !== request) return;
      model = result;
      draw();
      const count = model.count;
      const notes = [];
      if (simulatedJobs.length) notes.push(count + ' of ' + simulatedJobs.length + ' toolpaths shown');
      if (edgeProfileData) notes.push('Selected edge shown as a guide line; edge cut is omitted from the ISO model.');
      else if (!simulatedJobs.length) notes.push('No toolpaths selected.');
      if (clearance) notes.push('Includes the matching end-mill clearance pass.');
      if (missingClearance) notes.push('Matching clearance pass is missing. Regenerate the flat-bottom groove.');
      if (model.skipped.length) notes.push('Cutter geometry missing for ' + model.skipped.join(', ') + '. Choose a tool preset and regenerate to preview.');
      if (model.estimatedDrills.length) notes.push('Drawn hole diameter used for ' + model.estimatedDrills.join(', ') + '.');
      status.textContent = notes.join(' · ');
    } catch (error) {
      if (item === request) status.textContent = error.message || String(error);
    } finally {
      if (item === request) canvas.removeAttribute('aria-busy');
    }
  }

  document.getElementById('open-cut-preview').addEventListener('click', () => {
    if (dialog.open) return;
    const stock = readStock();
    stockLabel.textContent = [stock.width, stock.height, stock.thickness].map(value =>
      Number(value.toFixed(2))).join(' × ') + ' mm stock';
    const jobs = readJobs();
    operation.replaceChildren(new Option('All generated toolpaths', ''),
      ...jobs.map(job => new Option(job.name, String(job.id))));
    const edgeFinish = jobs.find(job => job.operation === 'edge-forming-finish');
    if (edgeFinish) operation.value = String(edgeFinish.id);
    dialog.showModal();
    update();
  });
  operation.addEventListener('change', update);
  for (const button of views) {
    button.addEventListener('click', () => {
      const nextAngled = button.dataset.cutView === 'angled';
      if (angled === nextAngled) return;
      angled = nextAngled;
      for (const view of views) view.setAttribute('aria-pressed', String(view === button));
      draw();
    });
  }
  dialog.addEventListener('close', () => {request++; model = null;});
  new ResizeObserver(draw).observe(canvas);
}
