import { file, getReduxState, gcode, machine, navigation, storage } from '@sienci/gsender-plugin-sdk';
import { subscribeToNcHandoff } from './nc-handoff.js';
import { DEFAULTS, SHORT_RETRACT_MM, SLOW_PROBE_TRAVEL_MM, compensateGcode, computeProjectMapOrigin, computeProjectMapSettings, interpolate, makeContourProbePoints, makeStlExportRecord, mapCoversProjectBounds, parseAbsoluteXYBounds, parseClosedContours, parseProbePosition, parseTravelLimits, parseWorkOffsetLine, pointInPolygon, probePositionMatches, rebaseGcodeCoordinates, validateMachineTarget, validateMap } from './heightmap.js';
import './style.css';
function validateBackupMap(map) {
    if (!map || typeof map !== 'object') throw new Error('The selected file does not contain a height map.');
    const validGrid = Array.isArray(map.z) && map.z.length >= 2 && Array.isArray(map.z[0]) && map.z[0].length >= 2
        && map.z.every((row) => Array.isArray(row) && row.length === map.z[0].length && row.every(Number.isFinite));
    const validSamples = Array.isArray(map.samples) && map.samples.length > 0
        && map.samples.every((sample) => sample && Number.isFinite(sample.x) && Number.isFinite(sample.y) && Number.isFinite(sample.z));
    if (!validGrid && !validSamples) throw new Error('The selected file has no complete rectangular grid or contour sample set.');
    return map;
}
async function exportMapBackup() {
    if (!state.map) return;
    const backup = { format: 'com.bakstaaj.surface-height-map.backup', version: 1, exportedAt: new Date().toISOString(), settings: currentSettings(), map: state.map };
    const fileName = 'surface-height-map-' + new Date().toISOString().slice(0, 10) + '.json';
    const result = await file.openSaveDialog({ content: JSON.stringify(backup, null, 2), options: { defaultFileName: fileName, title: 'Export height map and settings', filters: [{ name: 'Height map backup', extensions: ['json'] }] } });
    $('mapBackupStatus').textContent = result.success ? 'Height map and settings exported to ' + fileName + '.' : 'Export canceled.';
}
async function importMapBackup(selectedFile) {
    if (!selectedFile) return;
    const backup = JSON.parse(await selectedFile.text());
    if (backup?.format !== 'com.bakstaaj.surface-height-map.backup' || backup.version !== 1 || !backup.settings || typeof backup.settings !== 'object') throw new Error('Unsupported height map backup file.');
    const importedMap = validateBackupMap(backup.map);
    await storage.set('heightMap', importedMap);
    state.map = importedMap;
    populateSettings(backup.settings);
    await storage.set('settings', currentSettings());
    drawSurfaceMap();
    refreshUi();
    $('mapBackupStatus').textContent = 'Imported height map and settings from ' + selectedFile.name + '.';
}


const $ = (id) => document.getElementById(id);
const fields = ['lengthX', 'lengthY', 'pointsX', 'pointsY', 'fullRetract', 'fastFeed', 'slowFeed', 'puckThickness'];
const state = { origin: null, wposOrigin: null, probedOrigin: null, homeMachineZ: null, machinePosition: null, workPosition: null, positionMode: 'wpos', controllerHomed: false, adoptingHomedPosition: false, probeReportSequence: 0, probeWaiter: null, offsetParserSequence: 0, probeStatusSequence: 0, probeMotionStatus: '', probePinActive: false, probePinKnown: false, probeSignalTested: false, probeSignalTestCancelled: false, probeMoveGuard: null, probeMovePause: null, map: null, mapInvalid: false, stlExport: null, calibrationCheckpoint: null, calibrationChoiceResolve: null, file: null, project: null, analyzingProject: false, busy: false, stopRequested: false, abortPuck: null, calibrationReadings: [], calibrationReadingCount: 0, continuousJog: null };
const setNotice = (message, kind = '') => { $('notice').textContent = message; $('notice').className = kind; };
const setApplyStatus = (message, kind = '') => { $('applyStatus').textContent = message; $('applyStatus').className = kind; };
const n = (id) => Number($(id).value);
const round = (v) => Number(v.toFixed(4));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const calibrationLogKey = 'calibrationLog';
const calibrationProgressKey = 'fileFirstCalibrationProgress.v1';
const calibrationChunkSize = 64;
let calibrationLog = [];

function calibrationChunkKey(scanId, chunkIndex) {
    return `${calibrationProgressKey}:${scanId}:chunk:${chunkIndex}`;
}

function scanPlanSignature(points) {
    const source = points.map(({ x, y, kind }) => `${round(x)},${round(y)},${kind ?? 'grid'}`).join(';');
    let hash = 2166136261;
    for (let index = 0; index < source.length; index += 1) {
        hash ^= source.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return `${points.length}:${(hash >>> 0).toString(16)}`;
}

async function readCalibrationCheckpoint() {
    const saved = await storage.get(calibrationProgressKey, null);
    if (!saved || saved.version !== 1 || !saved.scanId || !Number.isInteger(saved.totalPoints)
        || saved.totalPoints < 1 || saved.totalPoints > 10201 || !Number.isInteger(saved.completedCount)
        || saved.completedCount < 0 || saved.completedCount > saved.totalPoints) return null;
    const samples = Array(saved.totalPoints).fill(null);
    const chunkCount = Math.ceil(saved.completedCount / calibrationChunkSize);
    for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
        const chunk = await storage.get(calibrationChunkKey(saved.scanId, chunkIndex), null);
        if (chunk?.scanId !== saved.scanId || !Array.isArray(chunk.samples)) continue;
        const start = chunkIndex * calibrationChunkSize;
        for (let offset = 0; offset < chunk.samples.length && start + offset < saved.completedCount; offset += 1) {
            const sample = chunk.samples[offset];
            if (sample && Number.isFinite(sample.x) && Number.isFinite(sample.y) && Number.isFinite(sample.z)) samples[start + offset] = sample;
        }
    }
    const firstMissing = samples.findIndex((sample) => !sample);
    saved.samples = samples;
    saved.completedCount = firstMissing < 0 ? samples.length : firstMissing;
    return saved;
}

function renderCalibrationCheckpoint() {
    const output = $('checkpointStatus');
    const checkpoint = state.calibrationCheckpoint;
    if (!output) return;
    if (!checkpoint) {
        output.textContent = '';
        output.hidden = true;
        return;
    }
    output.textContent = `${checkpoint.completedCount} of ${checkpoint.totalPoints} probe points saved. Home the machine and probe the same WPOS origin, then start calibration to resume or begin a new scan.`;
    output.hidden = false;
}

async function saveCalibrationCheckpointPoint(checkpoint, samples, pointIndex, referenceZ) {
    const chunkIndex = Math.floor(pointIndex / calibrationChunkSize);
    const chunkStart = chunkIndex * calibrationChunkSize;
    await storage.set(calibrationChunkKey(checkpoint.scanId, chunkIndex), {
        scanId: checkpoint.scanId,
        samples: samples.slice(chunkStart, pointIndex + 1),
    });
    checkpoint.completedCount = pointIndex + 1;
    checkpoint.referenceZ = referenceZ;
    const { samples: _samples, ...metadata } = checkpoint;
    await storage.set(calibrationProgressKey, metadata);
    checkpoint.samples = samples;
    state.calibrationCheckpoint = checkpoint;
    renderCalibrationCheckpoint();
}

async function clearCalibrationCheckpoint(checkpoint = state.calibrationCheckpoint) {
    if (checkpoint?.scanId && Number.isInteger(checkpoint.totalPoints)) {
        const chunkCount = Math.ceil(checkpoint.totalPoints / calibrationChunkSize);
        for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) await storage.delete(calibrationChunkKey(checkpoint.scanId, chunkIndex));
    }
    await storage.delete(calibrationProgressKey);
    state.calibrationCheckpoint = null;
    renderCalibrationCheckpoint();
}

function calibrationCheckpointMismatch(checkpoint, settings, flat) {
    const keys = [...fields, 'surfaceType', 'probeMode', 'wposOrigin', 'machineZeroX', 'machineZeroY'];
    const changed = keys.filter((key) => checkpoint.settings?.[key] !== settings[key]);
    if (changed.length) return `Saved scan settings differ (${changed.join(', ')}). Restore them or start a new scan.`;
    if (checkpoint.planSignature !== scanPlanSignature(flat)) return 'The imported project or calculated probe path differs from the saved scan.';
    const prior = checkpoint.wposOrigin;
    const current = state.wposOrigin;
    const close = (a, b, tolerance = 0.05) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tolerance;
    if (!prior?.mpos || !current?.mpos || prior.corner !== current.corner
        || prior.mpos.slice(0, 3).some((value, index) => !close(value, current.mpos[index]))
        || !close(prior.surfaceMachineZ, current.surfaceMachineZ)
        || !close(checkpoint.homeMachineZ, state.homeMachineZ, 0.1)) {
        return 'The re-probed WPOS origin or machine home differs from the saved calibration.';
    }
    return '';
}

function chooseCalibrationAction(checkpoint, mismatch = '') {
    const dialog = $('resumeCalibrationDialog');
    $('resumeCalibrationPrompt').textContent = mismatch
        ? `${checkpoint.completedCount} of ${checkpoint.totalPoints} points are saved. ${mismatch}`
        : `${checkpoint.completedCount} of ${checkpoint.totalPoints} points are saved. Resume at the first unmeasured point, or discard this progress and start a new scan?`;
    $('resumeSavedCalibration').hidden = Boolean(mismatch);
    dialog.showModal();
    return new Promise((resolve) => { state.calibrationChoiceResolve = resolve; });
}

function resolveCalibrationAction(action) {
    const resolve = state.calibrationChoiceResolve;
    state.calibrationChoiceResolve = null;
    $('resumeCalibrationDialog').close();
    resolve?.(action);
}

function restoreCalibrationReadings(checkpoint) {
    const referenceZ = checkpoint.referenceZ;
    const readings = checkpoint.samples.slice(0, checkpoint.completedCount).map((sample) => ({
        x: sample.x, y: sample.y, zAbs: sample.machineZ,
        zOffset: Number.isFinite(referenceZ) ? round(sample.z - referenceZ) : 0,
    }));
    state.calibrationReadingCount = readings.length;
    state.calibrationReadings = readings.reverse().slice(0, 10);
    renderProbeReadings();
}

async function logCalibration(message) {
    calibrationLog = [...calibrationLog, `${new Date().toISOString()} ${message}`].slice(-400);
    const output = $('calibrationLog');
    if (output) { output.value = calibrationLog.join('\n'); output.scrollTop = output.scrollHeight; }
    try { await storage.set(calibrationLogKey, calibrationLog); } catch (error) { console.warn('Could not persist calibration log', error); }
}

function renderProbeReadings() {
    const body = $('probeReadingsBody');
    body.replaceChildren();
    if (!state.calibrationReadings.length) {
        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 4;
        cell.className = 'empty-readings';
        cell.textContent = 'No readings collected in this calibration yet.';
        row.append(cell);
        body.append(row);
        $('probeReadingCount').textContent = 'No readings yet';
        return;
    }

    const shown = state.calibrationReadings.length;
    const noun = state.calibrationReadingCount === 1 ? 'reading' : 'readings';
    $('probeReadingCount').textContent = `Showing ${shown} of ${state.calibrationReadingCount} ${noun}`;
    for (const reading of state.calibrationReadings) {
        const row = document.createElement('tr');
        for (const value of [reading.x, reading.y, reading.zAbs, reading.zOffset]) {
            const cell = document.createElement('td');
            cell.textContent = value.toFixed(3);
            row.append(cell);
        }
        body.append(row);
    }
}

function drawSurfaceMap() {
    const panel = $('mapVisual');
    const map = state.map;
    $('exportMapBackup').disabled = !map;
    panel.hidden = !map;
    if (!map) return;
    const grid = map.z;
    const validRectGrid = Array.isArray(grid) && grid.length >= 2 && Array.isArray(grid[0]) && grid[0].length >= 2
        && grid.every((row) => Array.isArray(row) && row.length === grid[0].length && row.every(Number.isFinite));
    const validSamples = Array.isArray(map.samples) && map.samples.length > 0
        && map.samples.every((sample) => sample && Number.isFinite(sample.x) && Number.isFinite(sample.y) && Number.isFinite(sample.z));
    const validContourGrid = validSamples && Number.isInteger(map.pointsX) && map.pointsX >= 2
        && Number.isInteger(map.pointsY) && map.pointsY >= 2 && Number.isFinite(map.referenceZ);
    if (!validRectGrid && !validContourGrid) {
        state.mapInvalid = true;
        $('compensate').disabled = true;
        $('mapStats').textContent = 'Saved map data is incomplete or inconsistent.';
        setNotice('The saved height map has an incomplete grid and cannot be displayed or applied. Delete the saved map and calibrate again.', 'error');
        return;
    }
    state.mapInvalid = false;
    $('compensate').disabled = !state.file || !mapCoversProject() || state.busy || state.analyzingProject;
    const values = validSamples ? map.samples.map((sample) => sample.z) : grid.flat();
    if (map.fullMachineCoverage && Number.isFinite(map.referenceZ)) values.push(map.referenceZ);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min;
    $('mapStats').textContent = `Lowest ${min.toFixed(3)} mm · highest ${max.toFixed(3)} mm · range ${range.toFixed(3)} mm`;
    const factor = Number($('exaggeration').value);
    $('exaggerationValue').textContent = `${factor}×`;
    const canvas = $('surfaceCanvas');
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const color = (level) => {
        const stops = [[36, 91, 219], [25, 185, 165], [184, 214, 60], [245, 140, 50], [216, 56, 56]];
        const at = Math.min(1, Math.max(0, level)) * (stops.length - 1);
        const idx = Math.min(stops.length - 2, Math.floor(at));
        const t = at - idx;
        const rgb = stops[idx].map((channel, c) => Math.round(channel + (stops[idx + 1][c] - channel) * t));
        return `rgb(${rgb.join(',')})`;
    };
    const nx = map.pointsX;
    const ny = map.pointsY;
    const surfaceZ = Array.isArray(map.samples)
        ? Array.from({ length: ny }, (_, iy) => Array.from({ length: nx }, (_, ix) => {
            const x = map.originX + (map.directionX ?? 1) * map.lengthX * ix / (nx - 1);
            const y = map.originY + (map.directionY ?? 1) * map.lengthY * iy / (ny - 1);
            try { return interpolate(map, x, y); } catch { return map.referenceZ; }
        }))
        : map.z;
    const span = Math.min(width * 0.38, height * 0.34);
    const lift = Math.min(height * 0.24, span * factor * 0.08);
    const frontY = height * 0.78;
    const firstLevel = range > 0 ? (surfaceZ[0][0] - min) / range : 0.5;
    const points = surfaceZ.map((row, iy) => row.map((z, ix) => {
        const u = ix / (nx - 1);
        const v = iy / (ny - 1);
        const level = range > 0 ? (z - min) / range : 0.5;
        return { x: width / 2 + (u - v) * span, y: frontY - (u + v) * span * 0.43 - (level - firstLevel) * lift, level };
    }));
    for (let iy = 0; iy < ny - 1; iy += 1) {
        for (let ix = 0; ix < nx - 1; ix += 1) {
            const quad = [points[iy][ix], points[iy][ix + 1], points[iy + 1][ix + 1], points[iy + 1][ix]];
            const level = quad.reduce((sum, point) => sum + point.level, 0) / quad.length;
            ctx.beginPath();
            ctx.moveTo(quad[0].x, quad[0].y);
            for (let i = 1; i < quad.length; i += 1) ctx.lineTo(quad[i].x, quad[i].y);
            ctx.closePath();
            ctx.fillStyle = color(level);
            ctx.globalAlpha = 0.84;
            ctx.fill();
            ctx.globalAlpha = 1;
            ctx.strokeStyle = 'rgba(235,245,255,0.72)';
            ctx.lineWidth = 1;
            ctx.stroke();
        }
    }
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    for (const row of points) for (const point of row) {
        ctx.beginPath();
        ctx.arc(point.x, point.y, 2.2, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.font = '12px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = getComputedStyle(canvas).color;
    const corner = map.wposOriginCorner ?? 'front-left';
    const originIndices = { 'front-left': [0, 0], 'front-right': [nx - 1, 0], 'rear-left': [0, ny - 1], 'rear-right': [nx - 1, ny - 1], center: [(nx - 1) / 2, (ny - 1) / 2] };
    const [originXIndex, originYIndex] = originIndices[corner] ?? originIndices['front-left'];
    const interpolatePoint = (xPosition, yPosition) => {
        const x0 = Math.floor(xPosition), y0 = Math.floor(yPosition);
        const x1 = Math.min(nx - 1, x0 + 1), y1 = Math.min(ny - 1, y0 + 1);
        const tx = xPosition - x0, ty = yPosition - y0;
        const blend = (a, b, t) => a + (b - a) * t;
        return {
            x: blend(blend(points[y0][x0].x, points[y0][x1].x, tx), blend(points[y1][x0].x, points[y1][x1].x, tx), ty),
            y: blend(blend(points[y0][x0].y, points[y0][x1].y, tx), blend(points[y1][x0].y, points[y1][x1].y, tx), ty),
        };
    };
    const originPoint = interpolatePoint(originXIndex, originYIndex);
    const xPoint = points[0][nx - 1], yPoint = points[ny - 1][0];
    ctx.beginPath(); ctx.arc(originPoint.x, originPoint.y, 4.5, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.textAlign = 'left'; ctx.fillText('0,0', originPoint.x + 9, originPoint.y - 10);
    ctx.textAlign = 'left'; ctx.fillText('X', xPoint.x + 9, xPoint.y - 4);
    ctx.textAlign = 'right'; ctx.fillText('Y', yPoint.x - 9, yPoint.y - 4);
}

function currentSettings() {
    return {
        ...Object.fromEntries(fields.map((id) => [id, n(id)])),
        retract: SHORT_RETRACT_MM,
        machineZeroX: n('machineZeroX'),
        machineZeroY: n('machineZeroY'),
        surfaceType: document.querySelector('input[name="surfaceType"]:checked').value,
        probeMode: document.querySelector('input[name="probeMode"]:checked')?.value ?? DEFAULTS.probeMode,
        wposOrigin: selectedWposOrigin(),
    };
}

function populateSettings(saved = {}) {
    for (const id of fields) {
        const value = saved[id];
        const missingOrInvalid = value == null || value === '' || !Number.isFinite(Number(value));
        const selectedValue = missingOrInvalid ? DEFAULTS[id] : value;
        $(id).value = String(selectedValue);
    }
    const surfaceType = ['conductive', 'puck', 'switch'].includes(saved.surfaceType) ? saved.surfaceType : DEFAULTS.surfaceType;
    document.querySelector(`input[name="surfaceType"][value="${surfaceType}"]`).checked = true;
    const probeMode = ['fast', 'precise'].includes(saved.probeMode) ? saved.probeMode : DEFAULTS.probeMode;
    document.querySelector(`input[name="probeMode"][value="${probeMode}"]`).checked = true;
    const origin = ['front-left', 'front-right', 'rear-left', 'rear-right', 'center'].includes(saved.wposOrigin) ? saved.wposOrigin : 'front-left';
    document.querySelector(`input[name="wposOrigin"][value="${origin}"]`).checked = true;
    for (const id of ['machineZeroX', 'machineZeroY']) {
        const value = saved[id];
        $(id).value = String(value == null || value === '' || !Number.isFinite(Number(value)) ? 0 : value);
    }
    updatePuckThicknessVisibility();
}

function updatePuckThicknessVisibility() {
    $('puckThicknessField').hidden = document.querySelector('input[name="surfaceType"]:checked').value !== 'puck';
}

function updateWorkZeroVisibility() {
    $('machineZeroFields').hidden = $('workZeroMode').value !== 'machine';
}

function selectedWposOrigin() {
    return document.querySelector('input[name="wposOrigin"]:checked')?.value ?? 'front-left';
}

function mapFrontLeftFromWposOrigin(origin, corner, lengthX, lengthY, directionX, directionY) {
    const xOffset = corner.endsWith('right') ? -directionX * lengthX : corner === 'center' ? -directionX * lengthX / 2 : 0;
    const yOffset = corner.startsWith('rear') ? -directionY * lengthY : corner === 'center' ? -directionY * lengthY / 2 : 0;
    return { x: round(origin.x + xOffset), y: round(origin.y + yOffset) };
}

function renderContourPreview() {
    const svg = $('contourPreview');
    const polygon = state.project?.contour;
    svg.hidden = !polygon?.length;
    if (!polygon?.length) return;
    const xs = polygon.map((point) => point.x), ys = polygon.map((point) => point.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const scale = Math.min(280 / Math.max(maxX - minX, 0.001), 160 / Math.max(maxY - minY, 0.001));
    const offsetX = (320 - (maxX - minX) * scale) / 2;
    const offsetY = (200 - (maxY - minY) * scale) / 2;
    $('contourPreviewShape').setAttribute('points', polygon.map((point) => `${offsetX + (point.x - minX) * scale},${200 - offsetY - (point.y - minY) * scale}`).join(' '));
}

function readProjectGeometry() {
    return { lengthX: n('lengthX'), lengthY: n('lengthY'), pointsX: n('pointsX'), pointsY: n('pointsY') };
}

function validateProjectGeometry(settings) {
    if (![settings.lengthX, settings.lengthY].every((value) => Number.isFinite(value) && value > 0)) {
        throw new Error('Map Length X and Width Y must be positive numbers.');
    }
    if (![settings.pointsX, settings.pointsY].every((value) => Number.isInteger(value) && value >= 2 && value <= 101)) {
        throw new Error('X samples and Y samples must be whole numbers from 2 to 101.');
    }
}

function validateProjectGeometryState() {
    try { validateProjectGeometry(readProjectGeometry()); return true; }
    catch { return false; }
}

function renderProjectSummary() {
    const project = state.project;
    if (!project) return;
    const { settings, bounds, mappingMode } = project;
    const gridSummary = mappingMode === 'contour'
        ? `closed perimeter plus ${settings.pointsX} × ${settings.pointsY} interior grid`
        : `rectangular grid ${settings.pointsX} × ${settings.pointsY} (${settings.pointsX * settings.pointsY} points)`;
    $('projectSummary').textContent = project.manual
        ? `${settings.lengthX.toFixed(3)} × ${settings.lengthY.toFixed(3)} mm manual rectangular map area · ${gridSummary} · map placement is set by probing the selected WPOS origin.`
        : `${settings.lengthX.toFixed(3)} × ${settings.lengthY.toFixed(3)} mm map area · file bounds X${bounds.minX.toFixed(3)}…${bounds.maxX.toFixed(3)}, Y${bounds.minY.toFixed(3)}…${bounds.maxY.toFixed(3)} · map placement is set by probing the selected WPOS origin · ${gridSummary}`;
    if (!validateProjectGeometryState()) {
        $('projectStatus').textContent = 'Enter positive map dimensions and whole-number sample counts from 2 to 101.';
        $('projectStatus').className = 'error';
    } else if (state.map && mapCoversProject()) {
        $('projectStatus').textContent = `Project fits within the saved scan. Applying the map aligns its minimum X/Y to saved map origin X${state.map.originX.toFixed(3)} Y${state.map.originY.toFixed(3)}; the scan is not changed.`;
        $('projectStatus').className = 'success';
    } else {
        $('projectStatus').textContent = 'Map setup is ready. Home the machine, jog to the selected material origin, then probe WPOS origin.';
        $('projectStatus').className = 'success';
    }
}

async function updateProjectGeometry() {
    if (!state.project) { await saveSettings(); return; }
    const geometry = readProjectGeometry();
    try { validateProjectGeometry(geometry); }
    catch (error) {
        $('projectStatus').textContent = error.message;
        $('projectStatus').className = 'error';
        await refreshUi();
        return;
    }
    const previous = state.project.settings;
    const changed = ['lengthX', 'lengthY', 'pointsX', 'pointsY'].some((key) => Number(previous[key]) !== geometry[key]);
    state.project.settings = { ...previous, ...geometry, pointCount: geometry.pointsX * geometry.pointsY };
    if (changed && state.wposOrigin) invalidateWposOrigin('Map setup changed. Probe the selected WPOS origin again before calibration.');
    renderProjectSummary();
    await saveSettings();
    await refreshUi();
}

function renderStlExport() {
    const panel = $('stlExportPanel');
    const output = state.stlExport;
    panel.hidden = !output || typeof output.text !== 'string' || typeof output.filename !== 'string';
    if (panel.hidden) return;
    panel.open = true;
    $('stlExportSummary').textContent = `${output.filename} · ${(new TextEncoder().encode(output.text).length / 1024).toFixed(1)} KiB in plugin storage`;
    $('stlText').value = output.text;
}

async function saveSettings() {
    try { await storage.set('settings', currentSettings()); }
    catch (err) { setNotice(`Could not save plugin settings: ${err.message}`, 'error'); }
}

function positionVector(position) {
    if (Array.isArray(position)) return position.slice(0, 3).map(Number);
    if (position && typeof position === 'object') return [Number(position.x), Number(position.y), Number(position.z)];
    return null;
}

function renderMachineDro() {
    const mode = $('coordinateMode');
    if (mode) {
        mode.textContent = state.positionMode === 'wpos' ? 'WPOS' : 'MPOS';
        mode.setAttribute('aria-pressed', String(state.positionMode === 'wpos'));
        mode.title = state.positionMode === 'wpos' ? 'Showing the active work coordinate position. Click to show machine position.' : 'Showing machine position. Click to show the active work coordinate position.';
    }
    const position = state.positionMode === 'wpos' ? state.workPosition : state.machinePosition;
    ['X', 'Y', 'Z'].forEach((axis, index) => {
        const value = position?.[index];
        $(`dro${axis}`).textContent = Number.isFinite(value) ? value.toFixed(3) : '—';
    });
}

function updateDroPositions(status) {
    state.machinePosition = positionVector(status?.mpos);
    state.workPosition = positionVector(status?.wpos);
    renderMachineDro();
}

async function openGotoXYDialog() {
    if (state.busy || !state.controllerHomed || !Number.isFinite(state.homeMachineZ)) return;
    const position = state.positionMode === 'wpos' ? state.workPosition : state.machinePosition;
    if (!position || !position.slice(0, 2).every(Number.isFinite)) {
        setNotice(`Cannot open GOTO XY: the ${state.positionMode.toUpperCase()} position is not available yet.`, 'error');
        return;
    }
    $('gotoXYMode').textContent = state.positionMode === 'wpos'
        ? 'Enter coordinates in the active work coordinate system (WPOS).'
        : 'Enter machine coordinates (MPOS).';
    $('gotoX').value = position[0].toFixed(3);
    $('gotoY').value = position[1].toFixed(3);
    state.gotoXYContext = null;
    $('gotoX').disabled = true;
    $('gotoY').disabled = true;
    $('confirmGotoXY').disabled = true;
    $('gotoXYError').className = 'goto-xy-error';
    $('gotoXYError').textContent = 'Reading controller travel limits and coordinate offsets…';
    $('gotoXYError').hidden = false;
    $('gotoXYDialog').showModal();
    $('gotoX').focus();
    const mode = state.positionMode;
    try {
        const limits = await readTravelLimits();
        const activeWcs = await readActiveWcs();
        const offsets = await readCoordinateOffsets(activeWcs);
        const offsetX = mode === 'wpos' ? offsets[activeWcs][0] + offsets.G92[0] : 0;
        const offsetY = mode === 'wpos' ? offsets[activeWcs][1] + offsets.G92[1] : 0;
        const fullRetractWpos = n('fullRetract');
        const machineRetractZ = fullRetractWpos + offsets[activeWcs][2] + offsets.G92[2];
        if (!Number.isFinite(fullRetractWpos) || !Number.isFinite(machineRetractZ)
            || machineRetractZ < limits.minZ || machineRetractZ > limits.maxZPosition) {
            throw new Error(`Full Retract Height WPOS Z${fullRetractWpos} maps to machine Z${machineRetractZ.toFixed(3)}, outside allowed Z travel ${limits.minZ} to ${limits.maxZPosition} mm.`);
        }
        const machineMinX = limits.minX;
        const machineMaxX = limits.maxXPosition ?? limits.maxX;
        const machineMinY = limits.minY;
        const machineMaxY = limits.maxYPosition ?? limits.maxY;
        state.gotoXYContext = {
            mode, limits, offsetX, offsetY, fullRetractWpos, machineRetractZ,
            minX: machineMinX - offsetX, maxX: machineMaxX - offsetX,
            minY: machineMinY - offsetY, maxY: machineMaxY - offsetY,
        };
        for (const [axis, min, max] of [
            ['X', state.gotoXYContext.minX, state.gotoXYContext.maxX],
            ['Y', state.gotoXYContext.minY, state.gotoXYContext.maxY],
        ]) {
            const input = $(`goto${axis}`);
            input.min = min.toFixed(3);
            input.max = max.toFixed(3);
            input.disabled = false;
        }
        const limitFlags = [
            limits.softLimitsEnabled ? '$20 soft limits on' : '$20 soft limits off',
            limits.hardLimitsEnabled ? '$21 hard limits on' : '$21 hard limits off',
        ].join('; ');
        $('gotoXYError').textContent = `Allowed ${mode.toUpperCase()} range: X ${state.gotoXYContext.minX.toFixed(3)} to ${state.gotoXYContext.maxX.toFixed(3)} mm; Y ${state.gotoXYContext.minY.toFixed(3)} to ${state.gotoXYContext.maxY.toFixed(3)} mm. Full retract maps to machine Z${machineRetractZ.toFixed(3)} mm (${limitFlags}).`;
        updateGotoXYValidation();
    } catch (error) {
        state.gotoXYContext = null;
        $('gotoXYError').className = 'goto-xy-error';
        $('gotoXYError').textContent = `Cannot check this move against controller limits: ${error.message}. Move is disabled.`;
        $('gotoXYError').hidden = false;
        await logCalibration(`GOTO XY limit check failed: ${error.message}`);
    }
}

function updateGotoXYValidation() {
    const context = state.gotoXYContext;
    const error = $('gotoXYError');
    const move = $('confirmGotoXY');
    if (!context) { move.disabled = true; return; }
    const xText = $('gotoX').value.trim(), yText = $('gotoY').value.trim();
    const x = Number(xText), y = Number(yText);
    if (!xText || !yText || ![x, y].every(Number.isFinite)) {
        move.disabled = true;
        error.className = 'goto-xy-error';
        error.textContent = 'Enter valid X and Y coordinates to check the target.';
        error.hidden = false;
        return;
    }
    const machineTarget = { x: x + context.offsetX, y: y + context.offsetY };
    try {
        validateMachineTarget(machineTarget, context.limits);
        move.disabled = false;
        error.className = 'goto-xy-error success';
        error.textContent = `Target is within machine travel (MPOS X${machineTarget.x.toFixed(3)} Y${machineTarget.y.toFixed(3)}).`;
    } catch {
        move.disabled = true;
        error.className = 'goto-xy-error';
        error.textContent = `Warning: this target is outside machine XY travel and may trigger a soft or hard limit. Allowed ${context.mode.toUpperCase()} range: X ${context.minX.toFixed(3)} to ${context.maxX.toFixed(3)} mm; Y ${context.minY.toFixed(3)} to ${context.maxY.toFixed(3)} mm.`;
    }
    error.hidden = false;
}

async function goToXYFromDialog() {
    const xText = $('gotoX').value.trim();
    const yText = $('gotoY').value.trim();
    const x = Number(xText), y = Number(yText);
    const validationError = $('gotoXYError');
    if (!state.gotoXYContext || $('confirmGotoXY').disabled) return;
    if (!xText || !yText || ![x, y].every(Number.isFinite)) {
        validationError.textContent = 'Enter valid X and Y coordinates in millimetres.';
        validationError.hidden = false;
        return;
    }
    if (state.busy || !state.controllerHomed) return;
    const mode = state.positionMode;
    const target = { x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) };
    $('gotoXYDialog').close();
    state.busy = true;
    await refreshUi();
    setNotice(`Moving to ${mode.toUpperCase()} X${target.x.toFixed(3)} Y${target.y.toFixed(3)} while preserving Z…`);
    try {
        const initial = await statusSnapshot();
        if (initial.state !== 'Idle') throw new Error(`GOTO XY requires an idle machine (current state: ${initial.state}).`);
        const limits = await readTravelLimits();
        let machineTarget;
        let command;
        const activeWcs = await readActiveWcs();
        const offsets = await readCoordinateOffsets(activeWcs);
        const fullRetractWpos = n('fullRetract');
        const machineRetractZ = fullRetractWpos + offsets[activeWcs][2] + offsets.G92[2];
        if (!Number.isFinite(machineRetractZ) || machineRetractZ < limits.minZ || machineRetractZ > limits.maxZPosition) {
            throw new Error(`Full Retract Height maps to machine Z${machineRetractZ.toFixed(3)} mm, outside allowed Z travel ${limits.minZ} to ${limits.maxZPosition} mm.`);
        }
        const currentMpos = await readFreshMachinePosition();
        if (mode === 'mpos') {
            machineTarget = validateMachineTarget(target, limits);
            command = `G21 G90 G53 G0 X${target.x.toFixed(3)} Y${target.y.toFixed(3)}`;
        } else {
            const wcsOffset = offsets[activeWcs], g92Offset = offsets.G92;
            machineTarget = validateMachineTarget({
                x: target.x + wcsOffset[0] + g92Offset[0],
                y: target.y + wcsOffset[1] + g92Offset[1],
            }, limits);
            command = `G21 G90 G53 G0 X${machineTarget.x.toFixed(3)} Y${machineTarget.y.toFixed(3)}`;
        }
        await machine.setBusy(true, `GOTO ${mode.toUpperCase()} X${target.x.toFixed(3)} Y${target.y.toFixed(3)}`);
        invalidateWposOrigin('Machine moved to a new XY position. Probe the selected WPOS origin again before calibration.');
        const raisingZ = currentMpos[2] < machineRetractZ - 0.001;
        await logCalibration(`GOTO XY requested: mode=${mode.toUpperCase()} target X${target.x.toFixed(3)} Y${target.y.toFixed(3)}; current machine Z${currentMpos[2].toFixed(3)}, full retract target machine Z${machineRetractZ.toFixed(3)}; ${raisingZ ? 'raising Z before XY' : 'keeping Z at its current height'}; machine command=${command}.`);
        if (raisingZ) {
            await sendAndWait(`G21 G90 G53 G0 Z${machineRetractZ.toFixed(3)}`, 30000);
            await waitForMachinePosition({ Z: machineRetractZ }, ['Z'], 30000);
        }
        await moveXYWithProbeGuard(command, `to ${mode.toUpperCase()} X${target.x.toFixed(3)} Y${target.y.toFixed(3)}`);
        const actualMpos = await waitForMachinePosition({ X: machineTarget.x, Y: machineTarget.y }, ['X', 'Y'], 30000);
        const actualWpos = [actualMpos[0] - offsets[activeWcs][0] - offsets.G92[0], actualMpos[1] - offsets[activeWcs][1] - offsets.G92[1]];
        state.machinePosition = actualMpos;
        state.workPosition = [...actualWpos, state.workPosition?.[2] ?? 0];
        renderMachineDro();
        const confirmed = Math.abs(actualMpos[0] - machineTarget.x) <= 0.1 && Math.abs(actualMpos[1] - machineTarget.y) <= 0.1
            && Math.abs(actualWpos[0] - target.x) <= 0.1 && Math.abs(actualWpos[1] - target.y) <= 0.1;
        await logCalibration(`GOTO XY verification from fresh GRBL status: mode=${mode.toUpperCase()} requested X${target.x.toFixed(3)} Y${target.y.toFixed(3)}; expected MPos X${machineTarget.x.toFixed(3)} Y${machineTarget.y.toFixed(3)}; reported MPos X${actualMpos[0].toFixed(3)} Y${actualMpos[1].toFixed(3)}; calculated WPos X${actualWpos[0].toFixed(3)} Y${actualWpos[1].toFixed(3)}.`);
        if (!confirmed) {
            throw new Error(`Controller position does not match the requested ${mode.toUpperCase()} XY. Fresh status reports MPos X${actualMpos[0].toFixed(3)} Y${actualMpos[1].toFixed(3)} and calculated WPos X${actualWpos[0].toFixed(3)} Y${actualWpos[1].toFixed(3)}.`);
        }
        setNotice(`Arrived at ${mode.toUpperCase()} X${target.x.toFixed(3)} Y${target.y.toFixed(3)}; Z is at or above Full Retract Height.`, 'success');
    } catch (error) {
        await logCalibration(`GOTO XY ERROR: ${error.message}`);
        setNotice(error.message, 'error');
    } finally {
        state.busy = false;
        try { await machine.setBusy(false); } catch { /* disconnected */ }
        await refreshUi();
    }
}

async function controllerSnapshot() {
    const reduxState = await getReduxState();
    if (!reduxState?.connection?.isConnected) throw new Error('Connect to the controller in gSender before continuing.');
    const status = reduxState?.controller?.state?.status;
    const mpos = positionVector(status?.mpos);
    if (!mpos || !mpos.every(Number.isFinite)) throw new Error('gSender has not reported a valid machine position yet. Wait for a controller status update and try again.');
    updateDroPositions(status);
    return { state: status.activeState ?? 'unknown', mpos, wpos: positionVector(status.wpos) };
}

async function statusSnapshot() {
    await pause(300);
    return controllerSnapshot();
}

async function readFreshMachinePosition(timeoutMs = 2500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const previousSequence = state.probeStatusSequence;
        await machine.command('?');
        const reportDeadline = Math.min(deadline, Date.now() + 500);
        while (state.probeStatusSequence <= previousSequence && Date.now() < reportDeadline) await pause(20);
        if (state.latestMachinePositionSequence > previousSequence && state.latestMachinePosition) {
            return [...state.latestMachinePosition];
        }
    }
    throw new Error('The controller did not provide a fresh machine-position report after the move. Check gSender status reporting and try again.');
}

async function waitForMachinePosition(target, axes, timeoutMs = 30000) {
    const indexes = { X: 0, Y: 1, Z: 2 };
    const deadline = Date.now() + timeoutMs;
    let stableReports = 0;
    let latest = null;
    while (Date.now() < deadline) {
        try {
            latest = await readFreshMachinePosition(Math.min(1500, deadline - Date.now()));
        } catch (error) {
            if (Date.now() >= deadline) throw error;
            await pause(100);
            continue;
        }
        if (state.probeMotionStatus === 'Alarm') throw new Error('Controller entered Alarm state while waiting for the requested position. Resolve the alarm in gSender before continuing.');
        const atTarget = axes.every((axis) => Math.abs(latest[indexes[axis]] - target[axis]) <= 0.1);
        stableReports = atTarget && state.probeMotionStatus === 'Idle' ? stableReports + 1 : 0;
        if (stableReports >= 2) return latest;
        await pause(75);
    }
    const targetText = axes.map((axis) => `${axis}${target[axis].toFixed(3)}`).join(' ');
    const actualText = latest ? axes.map((axis) => `${axis}${latest[indexes[axis]].toFixed(3)}`).join(' ') : 'no position report';
    throw new Error(`Timed out waiting for the controller to reach ${targetText} and become idle. Latest machine position: ${actualText}.`);
}

function renderProbeSignalStatus(message = '') {
    const output = $('probeSignalStatus');
    if (!output) return;
    output.textContent = message || (state.probeSignalTested
        ? 'Probe signal verified: gSender detected activation and release.'
        : 'Safety check required: test the probe signal before probing the WPOS origin.');
    output.className = state.probeSignalTested ? 'probe-signal-status success' : 'probe-signal-status error';
}

function showProbeSignalDialog() {
    const dialog = $('probeSignalDialog');
    const status = $('probeSignalDialogStatus');
    const action = $('continueProbeSignalTest');
    const cancel = $('cancelProbeSignalTest');
    state.probeSignalTestCancelled = false;
    state.probeSignalTested = false;
    renderProbeSignalStatus();
    status.textContent = 'Waiting for the probe input to be clear. Status is checked every 0.7 seconds.';
    status.className = 'probe-signal-status error';
    action.disabled = true;
    action.textContent = 'Continue to WPOS probe';
    dialog.showModal();
    return new Promise((resolve) => {
        let finished = false;
        const finish = (accepted) => {
            if (finished) return;
            finished = true;
            state.probeSignalTestCancelled = !accepted;
            dialog.close();
            dialog.oncancel = null;
            action.onclick = null;
            cancel.onclick = null;
            resolve(accepted);
        };
        dialog.oncancel = (event) => { event.preventDefault(); finish(false); };
        cancel.onclick = () => finish(false);
        action.onclick = () => { if (state.probeSignalTested) finish(true); };
        void (async () => {
            let clearBaselineSeen = false;
            let activationSeen = false;
            await logCalibration('WPOS origin probe: automatic probe-signal monitoring started (700 ms polling).');
            while (!finished && !state.probeSignalTestCancelled && !state.probeSignalTested) {
                const cycleStarted = Date.now();
                const previousSequence = state.probeStatusSequence;
                try {
                    await machine.command('?');
                    const reportDeadline = Date.now() + 450;
                    while (!finished && !state.probeSignalTestCancelled
                        && state.probeStatusSequence <= previousSequence && Date.now() < reportDeadline) await pause(20);
                    if (state.probeStatusSequence > previousSequence) {
                        if (!state.probePinKnown) {
                            status.textContent = 'Waiting for gSender to report the probe-pin state (Pn:...).';
                            status.className = 'probe-signal-status error';
                        } else if (!state.probePinActive) {
                            if (!clearBaselineSeen) {
                                clearBaselineSeen = true;
                                status.textContent = 'Probe input is clear. Activate the probe now; monitoring continues automatically.';
                                status.className = 'probe-signal-status';
                            } else if (activationSeen) {
                                state.probeSignalTested = true;
                                action.disabled = false;
                                status.textContent = 'Probe activation and release detected. Continue to the WPOS origin probe.';
                                status.className = 'probe-signal-status success';
                                await logCalibration('WPOS origin probe: probe-pin activation and release detected; signal test passed.');
                                renderProbeSignalStatus();
                            }
                        } else if (!clearBaselineSeen) {
                            status.textContent = 'Probe input is active. Release it first; monitoring will then wait for a new activation.';
                            status.className = 'probe-signal-status error';
                        } else if (!activationSeen) {
                            activationSeen = true;
                            status.textContent = 'Probe activation detected. Release the probe now.';
                            status.className = 'probe-signal-status';
                            await logCalibration('WPOS origin probe: probe-pin activation detected.');
                        }
                    }
                } catch (error) {
                    status.textContent = `Waiting for controller probe status: ${error.message}`;
                    status.className = 'probe-signal-status error';
                }
                const waitMs = Math.max(0, 700 - (Date.now() - cycleStarted));
                if (!finished && !state.probeSignalTestCancelled && !state.probeSignalTested && waitMs) await pause(waitMs);
            }
        })();
    });
}

function receiveProbeMotionStatus(report) {
    const match = String(report?.line ?? '').trim().match(/^<([^>]*)>$/);
    if (!match) return;
    const statusFields = match[1].split('|');
    state.probeMotionStatus = statusFields[0];
    const mposField = statusFields.find((field) => field.startsWith('MPos:'));
    if (mposField) {
        const position = mposField.slice(5).split(',').slice(0, 3).map(Number);
        if (position.length === 3 && position.every(Number.isFinite)) {
            state.latestMachinePosition = position;
            state.latestMachinePositionSequence = state.probeStatusSequence + 1;
        }
    }
    const pinState = statusFields.find((field) => field.startsWith('Pn:'));
    // GRBL omits Pn entirely when no input pins are active. A valid status
    // report without Pn therefore means the probe input is clear, not unknown.
    state.probePinKnown = true;
    state.probePinActive = Boolean(pinState && pinState.slice(3).includes('P'));
    state.probeStatusSequence += 1;
    const guard = state.probeMoveGuard;
    if (guard?.active && guard.motionStarted && state.probePinActive && !guard.tripped) {
        guard.tripped = true;
        setNotice(`Probe input activated during ${guard.label}. Motion is pausing; clear the probe signal to resume.`, 'error');
        guard.holdPromise = machine.command('feedhold')
            .then(() => logCalibration(`PROBE INPUT ACTIVATED during ${guard.label}; feed hold sent.`))
            .catch(async (error) => {
                guard.holdError = error;
                await logCalibration(`PROBE INPUT ACTIVATED during ${guard.label}; feed-hold command failed: ${error.message}`);
            });
        state.probeMovePause = guard;
    }
    void refreshUi();
}

async function waitForFreshProbeStatus(previousSequence, timeoutMs = 1500) {
    await machine.command('?');
    const deadline = Date.now() + timeoutMs;
    while (state.probeStatusSequence <= previousSequence && Date.now() < deadline) await pause(20);
    return state.probeStatusSequence > previousSequence;
}

async function moveXYWithProbeGuard(line, label) {
    const targetX = line.match(/(?:^|\s)X(-?(?:\d+(?:\.\d*)?|\.\d+))/i);
    const targetY = line.match(/(?:^|\s)Y(-?(?:\d+(?:\.\d*)?|\.\d+))/i);
    if (!targetX || !targetY) throw new Error(`Cannot verify the XY target for travel ${label}.`);
    const target = { X: Number(targetX[1]), Y: Number(targetY[1]) };
    const guard = { active: false, tripped: false, holdPromise: null, label };
    state.probeMoveGuard = guard;
    try {
        const previousSequence = state.probeStatusSequence;
        if (!await waitForFreshProbeStatus(previousSequence)) throw new Error('Could not verify the probe input before XY travel. No move was sent; check controller status reporting and reconnect.');
        if (state.probePinActive) throw new Error(`Probe input is already active before XY travel ${label}. No move was sent; clear the probe signal first.`);
        await logCalibration(`Probe monitor armed for XY travel ${label}.`);
        await sendAndWait(line, 30000, () => {
            if (state.probePinActive) throw new Error(`Probe input is already active before XY travel ${label}. No move was sent; clear the probe signal first.`);
            guard.active = true;
            guard.motionStarted = true;
        });
        let until = Date.now() + 120000;
        let stableReports = 0;
        while (Date.now() < until) {
            if (guard.tripped) {
                await guard.holdPromise;
                if (guard.holdError) throw new Error(`Probe input activated during ${label}, but gSender could not send feed hold: ${guard.holdError.message}. Check the machine immediately.`);
                guard.active = false;
                await waitForProbeMoveToStop(guard);
                if (state.stopRequested) throw new Error('Calibration stopped after probe activation. The machine was left stopped; start a new calibration when ready.');
                setNotice(`Probe signal cleared and motion stopped during ${label}. Review the machine, then resume to finish this XY move.`);
                let resumeState = '';
                while (!resumeState) {
                    const resume = await new Promise((resolve) => { guard.resumeResolve = resolve; });
                    guard.resumeResolve = null;
                    if (!resume || state.stopRequested) throw new Error('Calibration stopped while paused after probe activation. The machine was left stopped; start a new calibration when ready.');
                    const statusSequence = state.probeStatusSequence;
                    if (!await waitForFreshProbeStatus(statusSequence) || state.probePinActive
                        || !['Idle', 'Hold:0'].includes(state.probeMotionStatus)) {
                        setNotice('Resume is available only after the machine has stopped and the probe input is clear.', 'error');
                        continue;
                    }
                    resumeState = state.probeMotionStatus;
                }
                until = Date.now() + 120000;
                stableReports = 0;
                state.probeMovePause = null;
                if (resumeState === 'Hold:0') {
                    guard.tripped = false;
                    guard.holdPromise = null;
                    guard.holdError = null;
                    guard.active = true;
                    await logCalibration(`Resume requested for ${label}; continuing the held XY move.`);
                    guard.motionStarted = true;
                    await machine.command('cyclestart');
                    continue;
                }
                // Some controllers report Idle after a hold/reset. Reissue
                // this same absolute target so we never probe at a partial
                // XY position; the move remains guarded by Pn:P monitoring.
                guard.tripped = false;
                guard.holdPromise = null;
                guard.holdError = null;
                guard.active = true;
                await logCalibration(`Resume requested for ${label}; controller is Idle, reissuing the XY target.`);
                await sendAndWait(line, 30000, () => {
                    if (state.probePinActive) throw new Error(`Probe input is active before resuming ${label}. No move was sent; clear the probe signal first.`);
                    guard.motionStarted = true;
                });
                continue;
            }
            let current;
            try {
                current = await readFreshMachinePosition(1500);
            } catch {
                await pause(100);
                continue;
            }
            if (state.probeMotionStatus === 'Alarm') throw new Error('Controller entered Alarm state after probe activation. Resolve the alarm in gSender before continuing.');
            const atTarget = Math.abs(current[0] - target.X) <= 0.1 && Math.abs(current[1] - target.Y) <= 0.1;
            stableReports = atTarget && state.probeMotionStatus === 'Idle' ? stableReports + 1 : 0;
            if (stableReports >= 2) break;
            await pause(75);
        }
        if (Date.now() >= until) throw new Error(`Timed out waiting for XY travel ${label} to finish or pause.`);
    } finally {
        guard.active = false;
        state.probeMovePause = null;
        if (state.probeMoveGuard === guard) state.probeMoveGuard = null;
    }
}

async function waitForProbeMoveToStop(guard, timeoutMs = 30000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
        if (state.stopRequested) throw new Error('Calibration stopped after probe activation. The machine was left stopped; start a new calibration when ready.');
        if (state.probeMotionStatus === 'Idle' || state.probeMotionStatus === 'Hold:0') return;
        const snapshot = await controllerSnapshot();
        if (snapshot.state === 'Alarm') throw new Error('Controller entered Alarm state after probe activation. Resolve the alarm in gSender before continuing.');
        await machine.command('?');
        await pause(100);
    }
    throw new Error(`Timed out waiting for XY travel ${guard.label} to stop after feed hold.`);
}

async function resumePausedCalibration() {
    const guard = state.probeMovePause;
    if (!guard?.resumeResolve) return;
    const previousSequence = state.probeStatusSequence;
    if (!await waitForFreshProbeStatus(previousSequence) || state.probePinActive
        || !['Idle', 'Hold:0'].includes(state.probeMotionStatus)) {
        await refreshUi();
        setNotice('Resume is available only after the machine has stopped and the probe input is clear.', 'error');
        return;
    }
    guard.resumeResolve(true);
}

async function waitIdle(timeoutMs = 30000) {
    const until = Date.now() + timeoutMs;
    await pause(150);
    while (Date.now() < until) {
        const snapshot = await statusSnapshot();
        if (snapshot.state === 'Idle') return snapshot;
        if (snapshot.state === 'Alarm') throw new Error('Controller entered Alarm state. Resolve the alarm in gSender before continuing.');
        await pause(200);
    }
    throw new Error('Timed out waiting for the machine to become idle.');
}

async function sendAndWait(line, timeout = 30000, beforeSend = null) {
    await logCalibration(`TX ${line}`);
    beforeSend?.();
    const result = await machine.query(line, { until: 'ok-or-error', timeout, maxLines: 50 });
    await logCalibration(`RX ${line}: ${JSON.stringify(result)}`);
    if (!result.complete || result.error || !result.ok) {
        throw new Error(`Controller did not accept “${line}”: ${result.error ?? result.lines.join(' ') ?? result.reason}`);
    }
    return result;
}

async function readTravelLimits() {
    let lastError = 'The controller did not return a complete settings response.';
    for (let attempt = 1; attempt <= 3; attempt += 1) {
        await logCalibration(`TX $$ settings query attempt ${attempt}/3.`);
        let result;
        try {
            result = await machine.query('$$', { until: 'ok-or-error', timeout: 10000, maxLines: 350 });
            await logCalibration(`RX $$ settings query attempt ${attempt}/3: ${JSON.stringify({ complete: result.complete, ok: result.ok, error: result.error, reason: result.reason, durationMs: result.durationMs, lineCount: result.lines?.length ?? 0, lines: result.lines ?? [] })}`);
        } catch (error) {
            lastError = error.message;
            await logCalibration(`RX/ERROR $$ settings query attempt ${attempt}/3: ${error.message}`);
        }
        if (!result) {
            // Query threw before returning a response; retry and preserve the error in the log.
        } else if (!result.complete || result.error || !result.ok) {
            lastError = result.error ?? result.reason ?? lastError;
            await logCalibration(`$$ attempt ${attempt}/3 was incomplete or rejected: ${lastError}`);
        } else {
            try {
                const settingsLines = result.lines.map((line) => String(line));
                const homingMask = readHomingMask(settingsLines);
                if (homingMask === null) throw new Error(`the $23 line was missing from ${settingsLines.length} returned lines`);
                const limits = parseTravelLimits(settingsLines);
                const hardLimitsEnabled = settingsLines.some((line) => /^\s*\$?21\s*=\s*1(?:\s|$)/i.test(line));
                const pullOffLine = settingsLines.find((line) => /^\s*\$?27\s*=/i.test(line));
                const pullOffMatch = pullOffLine?.match(/^\s*\$?27\s*=\s*(-?(?:\d+(?:\.\d*)?|\.\d+))(?:\s|$)/i);
                const pullOff = pullOffMatch ? Number(pullOffMatch[1]) : 0;
                if (hardLimitsEnabled && Number.isFinite(pullOff) && pullOff > 0) {
                    // $132 is measured from the post-homing position. Keep
                    // that Z=0 home endpoint valid and reserve pull-off at
                    // the far end, where the remaining axis travel is shorter.
                    if (limits.zHomePositive) limits.minZ += pullOff;
                    else limits.maxZPosition -= pullOff;
                    if (limits.minZ >= limits.maxZPosition) throw new Error('$27 homing pull-off leaves no usable Z travel within $132=' + limits.maxZ + ' mm.');
                }
                const resolved = { ...limits, homingMask, zHomePositive: (homingMask & 4) === 0 };
                await logCalibration('Controller travel: $23=' + homingMask + '; X=' + resolved.minX + '..' + resolved.maxXPosition + ' (' + resolved.maxX + ' mm), Y=' + resolved.minY + '..' + resolved.maxYPosition + ' (' + resolved.maxY + ' mm), Z=' + resolved.minZ + '..' + resolved.maxZPosition + (hardLimitsEnabled && pullOff > 0 ? ' ($27=' + pullOff + ' mm pull-off clearance applied)' : '') + '; probe scan direction X' + (resolved.directionX > 0 ? '+' : '-') + ' Y' + (resolved.directionY > 0 ? '+' : '-') + '.');
                await logCalibration(`$$ settings query attempt ${attempt}/3 parsed successfully; found $23=${homingMask}, $130=${resolved.maxX}, $131=${resolved.maxY}, $132=${resolved.maxZ}.`);
                const softLimitsEnabled = settingsLines.some((line) => /^\s*\$?20\s*=\s*1(?:\s|$)/i.test(line));
                return { ...resolved, softLimitsEnabled, hardLimitsEnabled, pullOff };
            } catch (error) {
                lastError = error.message;
                await logCalibration(`$$ settings query attempt ${attempt}/3 parse/validation failed: ${lastError}`);
            }
        }
        if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`Could not read a complete GRBL settings response (attempted $$ three times): ${lastError}. Check the controller connection and try again.`);
}

function readHomingMask(lines) {
    const match = (Array.isArray(lines) ? lines : [lines]).map((line) => String(line)).join('\n').match(/^\s*\$?23\s*=\s*(\d+)(?:\s|$)/im);
    return match ? Number(match[1]) : null;
}

async function readActiveWcs() {
    const result = await machine.query('$G', { until: 'ok-or-error', timeout: 8000, maxLines: 30 });
    if (!result.complete || result.error || !result.ok) throw new Error(`Could not read the active work coordinate system: ${result.error ?? result.reason ?? result.lines.join(' ')}`);
    const gcLine = result.lines.map(String).find((line) => /^\s*\[GC:/i.test(line));
    const activeWcs = gcLine?.match(/\b(G5[4-9])\b/i)?.[1]?.toUpperCase();
    if (!activeWcs) throw new Error(`Could not find an active G54–G59 work coordinate system in the controller's $G response: ${result.lines.join(' ')}`);
    return activeWcs;
}

async function readCoordinateOffsets(activeWcs) {
    const parserId = `surface-height-map-offset-${++state.offsetParserSequence}`;
    const registration = await machine.registerParser({
        id: parserId,
        mode: 'line',
        match: /^\[(?<name>G5[4-9]|G92):[-\d.,]+\]\s*$/i,
    });
    if (!registration.registered.includes(parserId) || registration.errors.length) {
        throw new Error(`Could not listen for coordinate offsets: ${registration.errors.map((entry) => entry.error ?? 'parser registration failed').join('; ')}`);
    }

    const offsets = {};
    let resolveOffset;
    const offsetReport = new Promise((resolve) => { resolveOffset = resolve; });
    const collect = (name, line) => {
        name = String(name ?? '').toUpperCase();
        const values = parseWorkOffsetLine(line, name);
        if (values) {
            offsets[name] = values;
            if (offsets[activeWcs] && offsets.G92) resolveOffset();
        }
    };
    const unsubscribe = machine.onParsed(parserId, (report) => collect(report.groups?.name, report.line));
    try {
        const result = await machine.query('$#', { until: 'ok-or-error', timeout: 8000, maxLines: 100 });
        if (!result.complete || result.error || !result.ok) throw new Error(`Could not read work offsets ($#): ${result.error ?? result.reason}`);
        for (const line of result.lines) {
            for (const name of ['G54', 'G55', 'G56', 'G57', 'G58', 'G59', 'G92']) collect(name, line);
        }
        if (!offsets[activeWcs] || !offsets.G92) {
            // Some controllers may send coordinate records after their `ok`; keep the
            // temporary line parser armed briefly to collect that late tail.
            await Promise.race([
                offsetReport,
                pause(2000),
            ]);
        }
        if (!offsets[activeWcs] || !offsets.G92) {
            const received = result.lines.map((line) => String(line).trim()).join(' | ') || '(no response lines)';
            throw new Error(`Could not read ${activeWcs} and G92 offsets from the controller's $# response. Expected [${activeWcs}:X,Y,Z,...] and [G92:X,Y,Z,...]. Received: ${received}`);
        }
        await pause(250);
        return offsets;
    } finally {
        unsubscribe();
        try { await machine.unregisterParser(parserId); } catch { /* connection may have closed */ }
    }
}

async function refreshUi() {
    let connected = false;
    try { connected = Boolean((await machine.getContext())?.connected); } catch { /* disconnected or SDK denied */ }
    if (!connected) {
        state.machinePosition = null;
        state.workPosition = null;
        state.homeMachineZ = null;
        state.controllerHomed = false;
        state.origin = null;
        state.wposOrigin = null;
        state.probedOrigin = null;
        state.probeSignalTested = false;
    }
    const homed = connected && state.controllerHomed && Number.isFinite(state.homeMachineZ);
    $('connection').textContent = connected ? 'Connected' : 'Not connected';
    renderMachineDro();
    $('connection').dataset.connected = String(connected);
    $('home').disabled = !connected || state.busy || state.analyzingProject;
    $('gotoXY').disabled = !homed || state.busy || state.analyzingProject;
    $('checkProject').disabled = !connected || !state.file || state.busy || state.analyzingProject;
    $('originSelector').disabled = !homed || state.busy;
    $('probeWpos').disabled = !homed || state.busy || !state.project || !validateProjectGeometryState();
    renderProbeSignalStatus();
    $('gotoOrigin').disabled = !homed || state.busy || !state.probedOrigin;
    $('jogStep').disabled = !homed || state.busy;
    for (const id of ['jogYPlus', 'jogXMinus', 'jogXPlus', 'jogYMinus', 'jogZPlus', 'jogZMinus']) $(id).disabled = !homed || state.busy;
    $('calibrate').disabled = !homed || state.busy || !state.origin || !state.wposOrigin || !state.project || !validateProjectGeometryState();
    $('resumeProbe').hidden = !state.probeMovePause;
    $('resumeProbe').disabled = !state.probeMovePause?.resumeResolve || state.probePinActive || !['Idle', 'Hold:0'].includes(state.probeMotionStatus);
    $('stop').disabled = !state.busy;
    $('compensate').disabled = !state.map || state.mapInvalid || !mapCoversProject() || !state.file || state.busy || state.analyzingProject;
    $('clearMap').disabled = !state.map || state.busy;
    $('exportStl').disabled = !state.map || state.busy;
    $('originLabel').textContent = state.wposOrigin ? `WPOS origin captured at machine X${state.wposOrigin.mpos[0].toFixed(3)} Y${state.wposOrigin.mpos[1].toFixed(3)}` : 'Probe the selected WPOS origin to enable calibration';
    $('homeLabel').textContent = homed ? `Machine already homed · safe Z${state.homeMachineZ.toFixed(3)}` : state.controllerHomed ? 'Machine homed · waiting for Idle position' : 'Machine not homed';
    $('mapSummary').textContent = state.map
        ? `${state.map.lengthX} × ${state.map.lengthY} mm · ${Array.isArray(state.map.samples) ? `contour map with ${state.map.samples.length} points` : `${state.map.pointsX} × ${state.map.pointsY} grid`} · WPOS origin ${state.map.wposOriginCorner ?? 'front-left'} · ${state.map.fullMachineCoverage ? 'full machine XY coverage; edges extend from measured probes' : `captured at machine X${state.map.originX.toFixed(3)} Y${state.map.originY.toFixed(3)}`} · ${new Date(state.map.createdAt).toLocaleString()}`
        : 'No height map saved.';
    $('fileLabelApply').textContent = state.file ? `${state.file.name} · ${(state.file.size / 1024).toFixed(1)} KB` : 'Import a G-code project above.';
    renderCalibrationCheckpoint();
    drawSurfaceMap();
}

async function adoptControllerHoming(hasHomed) {
    state.controllerHomed = Boolean(hasHomed);
    if (!state.controllerHomed) {
        state.homeMachineZ = null;
        state.origin = null;
        state.wposOrigin = null;
        state.probedOrigin = null;
        await refreshUi();
        return;
    }
    if (state.busy || Number.isFinite(state.homeMachineZ) || state.adoptingHomedPosition) {
        await refreshUi();
        return;
    }
    state.adoptingHomedPosition = true;
    try {
        const snapshot = await statusSnapshot();
        if (!state.controllerHomed || snapshot.state !== 'Idle') return;
        state.homeMachineZ = round(snapshot.mpos[2]);
        state.origin = null;
        setNotice('Machine is already homed. Select the WPOS origin, jog the probe above it, and use Probe WPOS origin.', 'success');
    } catch (err) {
        setNotice(`Machine is homed, but its current Z position could not be read: ${err.message}`, 'error');
    } finally {
        state.adoptingHomedPosition = false;
        await refreshUi();
    }
}

function mapCoversProject() {
    if (!state.project || !mapCoversProjectBounds(state.map, state.project.settings, state.project.limits)) return false;
    if (state.map?.fullMachineCoverage) return true;
    if (state.map?.contourMachine) {
        const contour = state.project.contour;
        if (contour) return contour.length === state.map.contourMachine.length && contour.every((point, index) => {
            const mapped = state.map.contourMachine[index];
            return Math.abs((point.x - state.project.bounds.minX) * (state.map.directionX ?? 1) - (mapped.x - state.map.originX)) < 0.05
                && Math.abs((point.y - state.project.bounds.minY) * (state.map.directionY ?? 1) - (mapped.y - state.map.originY)) < 0.05;
        });
        const b = state.project.bounds;
        const corners = [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }];
        return corners.every((p) => pointInPolygon({ x: (p.x - b.minX) * (state.map.directionX ?? 1) + state.map.originX, y: (p.y - b.minY) * (state.map.directionY ?? 1) + state.map.originY }, state.map.contourMachine));
    }
    return true;
}

function readProbePosition(result) {
    const line = result.lines.map((entry) => String(entry).trim()).find((entry) => /^\[PRB:/i.test(entry));
    const position = line && parseProbePosition(line);
    if (!position) throw new Error(`Probe did not trigger successfully. Response: ${result.lines.join(' ') || result.reason}`);
    return position;
}

async function exportSurfaceStl() {
    const button = $('exportStl');
    button.disabled = true;
    try {
        if (!state.map) throw new Error('Calibrate or load a saved height map before exporting an STL.');
        const record = makeStlExportRecord(state.map);
        await storage.set('stlExport', record);
        state.stlExport = record;
        renderStlExport();
        const saved = await file.openSaveDialog({
            content: record.text,
            options: { defaultFileName: record.filename, title: 'Save surface STL', filters: [{ name: 'STL mesh', extensions: ['stl'] }] },
        });
        $('stlStatus').textContent = saved.success
            ? `STL saved as ${record.filename}. The export text is also retained in plugin storage.`
            : 'STL save canceled. The export text remains available below.';
        $('stlStatus').className = saved.success ? 'success' : '';
    } catch (error) {
        $('stlStatus').textContent = error.message;
        $('stlStatus').className = 'error';
    } finally {
        button.disabled = !state.map || state.busy;
    }
}

async function copyStlText() {
    const output = state.stlExport;
    if (!output?.text) return;
    const field = $('stlText');
    try {
        if (!navigator.clipboard?.writeText) throw new Error('Clipboard write is unavailable in this gSender build.');
        await navigator.clipboard.writeText(output.text);
        $('copyStlStatus').textContent = 'STL text copied. Paste it into a plain-text editor and save with the .stl extension.';
        $('copyStlStatus').className = 'success';
    } catch {
        field.focus();
        field.select();
        field.setSelectionRange(0, field.value.length);
        $('copyStlStatus').textContent = 'Clipboard access was blocked. The STL text is selected; press Ctrl+C, paste it into a plain-text editor, and save with the .stl extension.';
        $('copyStlStatus').className = '';
    }
}

function receiveProbeReport(report) {
    const line = report.line ?? report.lines?.find((entry) => /^\s*\[PRB:/i.test(String(entry)));
    if (!line) return;
    state.probeReportSequence += 1;
    const waiter = state.probeWaiter;
    if (!waiter || state.probeReportSequence <= waiter.afterSequence || !probePositionMatches(line, waiter.expected)) return;
    if (/:0\]\s*$/i.test(String(line).trim())) {
        waiter.resolve({ missed: true });
        return;
    }
    try { waiter.resolve({ position: parseProbePosition(line) }); }
    catch (error) { waiter.resolve({ error }); }
}

function probeMissError(stage) {
    const error = new Error(`${stage} did not trigger within the configured probe travel.`);
    error.probeMiss = true;
    return error;
}

async function queryProbe(line, timeout, stage, expected) {
    await logCalibration(`TX ${stage}: ${line}`);
    let resolveReport;
    const reportPromise = new Promise((resolve) => { resolveReport = resolve; });
    const waiter = { expected, afterSequence: state.probeReportSequence, resolve: resolveReport };
    state.probeWaiter = waiter;
    try {
        const result = await machine.query(line, { until: 'ok-or-error', timeout, maxLines: 50 });
        await logCalibration(`RX ${stage}: ${JSON.stringify(result)}`);
        if (!result.complete || !result.ok || result.error) {
            throw new Error(`${stage} probe was not accepted. Controller response: ${result.error ?? result.lines.join(' ') ?? result.reason}`);
        }
        const reportLine = result.lines.map((entry) => String(entry).trim()).find((entry) => /^\[PRB:/i.test(entry) && probePositionMatches(entry, expected));
        if (reportLine) {
            if (/:0\]$/i.test(reportLine)) throw probeMissError(stage);
            return readProbePosition({ lines: [reportLine] });
        }

        setNotice(`${stage} probe was acknowledged. Waiting for its matching X/Y position report…`);
        let reportTimeout;
        const timeoutPromise = new Promise((_, reject) => {
            reportTimeout = setTimeout(() => reject(new Error(`The controller acknowledged the probe with “ok” but no matching [PRB:...] report arrived for X${expected.x.toFixed(3)} Y${expected.y.toFixed(3)}. Check the probe reporting stream and controller connection.`)), 10000);
        });
        let outcome;
        try {
            outcome = await Promise.race([reportPromise, timeoutPromise]);
        } catch (error) {
            const reduxState = await getReduxState().catch(() => null);
            const controllerStatus = reduxState?.controller?.state?.status;
            if (controllerStatus?.activeState === 'Alarm') {
                const code = controllerStatus.alarmCode == null ? '' : ` ${controllerStatus.alarmCode}`;
                throw new Error(`${stage} returned no [PRB:...] report and gSender reports Alarm${code}. Check the controller alarm before retrying.`);
            }
            const machinePosition = positionVector(controllerStatus?.mpos);
            if (controllerStatus?.activeState === 'Idle' && machinePosition?.every(Number.isFinite)) {
                setNotice(`${stage} completed, but its [PRB:...] report was not delivered. Using gSender's stopped machine position.`);
                return { x: machinePosition[0], y: machinePosition[1], z: machinePosition[2] };
            }
            if (controllerStatus?.activeState && controllerStatus.activeState !== 'Idle') {
                throw new Error(`${stage} returned no [PRB:...] position; gSender still reports ${controllerStatus.activeState}. Wait for Idle and check the controller before retrying.`);
            }
            throw error;
        } finally {
            clearTimeout(reportTimeout);
        }
        if (outcome.missed) throw probeMissError(stage);
        if (outcome.error) throw outcome.error;
        if (!outcome.position) throw new Error(`${stage} probe report did not contain a valid position.`);
        return outcome.position;
    } finally {
        if (state.probeWaiter === waiter) state.probeWaiter = null;
    }
}

function safeProbeTravel(distance, stage, pointLabel, currentZ, limits) {
    const zMinimum = limits.minZ;
    if (!Number.isFinite(currentZ)) throw new Error(`Could not read the current machine Z before ${stage.toLowerCase()} at ${pointLabel}.`);
    const available = currentZ - zMinimum - 0.1;
    if (!Number.isFinite(available) || available <= 0.1) throw new Error(`${stage} at ${pointLabel} has no safe downward Z travel remaining before the machine Z limit (${zMinimum.toFixed(3)} mm). Move to a higher safe Z before calibration.`);
    return Math.floor(Math.min(distance, available) * 1000) / 1000;
}

async function probeAtOnce(settings, point, index, total, limits, startingZ, attempt) {
    const pointLabel = `point ${index + 1}/${total} (X${point.x.toFixed(3)} Y${point.y.toFixed(3)})`;
    const fastTravel = safeProbeTravel(limits.maxZ, 'Fast probe', pointLabel, startingZ, limits);
    const retryLabel = attempt === 1 ? ' (retry)' : '';
    setNotice(`Fast probe on ${pointLabel}${retryLabel}: using ${fastTravel.toFixed(3)} mm, limited by available machine Z travel… keep hands clear.`);
    await queryProbe(`G91 G38.3 Z-${fastTravel} F${settings.fastFeed}`, 45000, `Fast probe on ${pointLabel}${retryLabel}`, point);
    if (settings.probeMode === 'fast') {
        setNotice(`Single fast probe contact registered on ${pointLabel}; reading the stopped position…`);
        const status = await statusSnapshot();
        return {
            x: status.mpos[0], y: status.mpos[1],
            z: status.mpos[2] - (settings.surfaceType === 'puck' ? settings.puckThickness : 0),
            machineZ: status.mpos[2],
        };
    }
    const interimRetract = SHORT_RETRACT_MM;
    setNotice(`Fast contact found on ${pointLabel}. Retracting ${interimRetract.toFixed(3)} mm before the slow touch…`);
    await sendAndWait(`G91 G0 Z${interimRetract}`);
    const slowStart = await waitIdle();
    const slowTravel = safeProbeTravel(SLOW_PROBE_TRAVEL_MM, 'Slow probe', pointLabel, slowStart.mpos[2], limits);
    setNotice(slowTravel < SLOW_PROBE_TRAVEL_MM
        ? `Slow probe at ${pointLabel}: limiting travel to ${slowTravel.toFixed(3)} mm to stay inside Z travel.`
        : `Slow probe on ${pointLabel}${retryLabel}…`);
    await queryProbe(`G91 G38.3 Z-${slowTravel} F${settings.slowFeed}`, 30000, `Slow probe on ${pointLabel}${retryLabel}`, point);
    setNotice(`Slow probe contact registered on ${pointLabel}. Reading the stopped Z position…`);
    const status = await statusSnapshot();
    return {
        x: status.mpos[0], y: status.mpos[1],
        z: status.mpos[2] - (settings.surfaceType === 'puck' ? settings.puckThickness : 0),
        machineZ: status.mpos[2],
    };
}

async function probeAt(settings, point, index, total, limits, startingZ, retryZ = startingZ) {
    try {
        return await probeAtOnce(settings, point, index, total, limits, startingZ, 0);
    } catch (error) {
        if (!error.probeMiss) throw error;
        const pointLabel = `point ${index + 1}/${total} (X${point.x.toFixed(3)} Y${point.y.toFixed(3)})`;
        await logCalibration(`PROBE MISS at ${pointLabel}: ${error.message} Returning to machine Z${retryZ.toFixed(3)} for one retry.`);
        setNotice(`${error.message} Returning to a safe height for one retry at ${pointLabel}…`);
        const status = await statusSnapshot();
        if (status.state !== 'Idle') throw new Error(`${error.message} One retry was not possible because the controller is ${status.state}; resolve the controller state and restart calibration.`);
        if (retryZ < limits.minZ || retryZ > limits.maxZPosition) throw new Error(`${error.message} One retry was not possible because the saved safe retry Z is outside machine travel.`);
        await sendAndWait(`G90 G53 G0 Z${retryZ.toFixed(3)}`);
        const retryStart = await waitIdle();
        await logCalibration(`Retrying ${pointLabel} once from machine Z${retryStart.mpos[2].toFixed(3)}.`);
        setNotice(`Retrying probe at ${pointLabel} once…`);
        try {
            return await probeAtOnce(settings, point, index, total, limits, retryStart.mpos[2], 1);
        } catch (retryError) {
            if (retryError.probeMiss) {
                const stopped = await statusSnapshot();
                if (stopped.state === 'Idle') {
                    await sendAndWait(`G90 G53 G0 Z${retryZ.toFixed(3)}`);
                    await waitIdle();
                }
                throw new Error(`${retryError.message} The single retry also missed; calibration stopped at ${pointLabel}.`);
            }
            throw retryError;
        }
    }
}

function confirmUser(message, title, buttonLabel = 'Continue') {
    $('dialogTitle').textContent = title;
    $('puckPrompt').textContent = message;
    $('continuePuck').textContent = buttonLabel;
    $('puckDialog').showModal();
    return new Promise((resolve, reject) => {
        state.abortPuck = () => { $('puckDialog').close(); reject(new Error('Calibration cancelled by user.')); };
        $('continuePuck').onclick = () => { state.abortPuck = null; $('puckDialog').close(); resolve(); };
        $('cancelPuck').onclick = () => state.abortPuck?.();
    });
}

function promptPuck(point, index, total) {
    return confirmUser(`Place the probe puck at grid point ${index + 1} of ${total} (machine X${point.x.toFixed(3)}, Y${point.y.toFixed(3)}), then confirm. Keep hands clear before continuing.`, 'Move the probe puck', 'Puck is in place');
}

function confirmG54Alignment(bounds, oldG54, targetG54) {
    const dialog = $('alignDialog');
    $('alignPrompt').textContent = `This will save G54 X/Y to ${targetG54.x.toFixed(3)}, ${targetG54.y.toFixed(3)} mm for the selected work-zero method. The saved offsets affect other G54 jobs until changed again. Current G54 is X${oldG54[0].toFixed(3)} Y${oldG54[1].toFixed(3)}.`;
    dialog.showModal();
    return new Promise((resolve) => {
        const finish = (accepted) => {
            dialog.close();
            dialog.oncancel = null;
            resolve(accepted);
        };
        $('confirmAlign').onclick = () => finish(true);
        $('cancelAlign').onclick = () => finish(false);
        dialog.oncancel = (event) => { event.preventDefault(); finish(false); };
    });
}

function confirmRectangleFallback({ title = 'No closed perimeter found', message = 'This file has no usable closed G-code contour. Use a rectangular probe area from the file’s minimum and maximum X/Y points? The probe grid may reach outside irregular stock.', button = 'Use rectangle from min/max' } = {}) {
    const dialog = $('rectangleFallbackDialog');
    $('rectangleFallbackTitle').textContent = title;
    $('rectangleFallbackPrompt').textContent = message;
    $('useRectangleFallback').textContent = button;
    dialog.showModal();
    return new Promise((resolve) => {
        const finish = (accepted) => {
            dialog.close();
            dialog.oncancel = null;
            resolve(accepted);
        };
        $('useRectangleFallback').onclick = () => finish(true);
        $('cancelRectangleFallback').onclick = () => finish(false);
        dialog.oncancel = (event) => { event.preventDefault(); finish(false); };
    });
}

function validateSettings(s, limits) {
    for (const id of fields) if (!Number.isFinite(s[id])) throw new Error(`Enter a valid number for ${id}.`);
    validateProjectGeometry(s);
    if (s.fullRetract <= 0) throw new Error('Full Retract Height must be greater than zero above WPOS Z0.');
    if (s.fastFeed <= 0 || s.slowFeed <= 0) throw new Error('Probe feeds must be greater than zero.');
    if (s.puckThickness < 0) throw new Error('Probe puck thickness cannot be negative.');
    if (!['conductive', 'puck', 'switch'].includes(s.surfaceType)) throw new Error('Choose Conductive, Puck, or Switch as the probe type.');
    if (!['fast', 'precise'].includes(s.probeMode)) throw new Error('Choose Fast or Precise as the probe method.');
}

async function homeMachine() {
    if (state.busy) return;
    state.homeMachineZ = null;
    state.controllerHomed = false;
    state.wposOrigin = null;
    state.probedOrigin = null;
    state.origin = null;
    state.busy = true; await refreshUi(); setNotice('Homing… keep clear of the machine.');
    try {
        const result = await machine.query('$H', { until: 'ok-or-error', timeout: 120000, maxLines: 80 });
        if (!result.complete || !result.ok || result.error) throw new Error(`Homing failed: ${result.error ?? result.lines.join(' ') ?? result.reason}`);
        const homeStatus = await waitIdle(30000);
        state.homeMachineZ = round(homeStatus.mpos[2]);
        if (Math.abs(homeStatus.mpos[0]) > 0.1 || Math.abs(homeStatus.mpos[1]) > 0.1) {
            throw new Error(`Homing finished at machine X${homeStatus.mpos[0].toFixed(3)} Y${homeStatus.mpos[1].toFixed(3)}; this workflow requires machine X0 Y0 at home before using it as the map origin.`);
        }
        state.controllerHomed = true;
        state.origin = null;
        await refreshUi();
        setNotice('Homing complete. Select the WPOS origin, jog the probe into position, then probe the origin.', 'success');
    } catch (err) { setNotice(err.message, 'error'); }
    finally { state.busy = false; await refreshUi(); }
}

function invalidateWposOrigin(message = '') {
    state.probeSignalTested = false;
    renderProbeSignalStatus();
    state.wposOrigin = null;
    state.origin = null;
    if (message) setNotice(message, 'error');
}

async function jogMachine(axis, sign) {
    if (state.busy || !state.controllerHomed || !['X', 'Y', 'Z'].includes(axis)) return;
    const step = $('jogStep').value;
    const continuous = step === 'continuous';
    if (continuous) return startContinuousJog(axis, sign, null);
    const distance = Number(step);
    invalidateWposOrigin('Machine jogged. Probe the selected WPOS origin again before calibration.');
    state.busy = true; await refreshUi();
    try {
        const status = await statusSnapshot();
        if (status.state !== 'Idle') throw new Error(`Jogging requires an idle machine (current state: ${status.state}).`);
        const limits = await readTravelLimits();
        const target = [...status.mpos];
        const index = { X: 0, Y: 1, Z: 2 }[axis];
        target[index] += sign * distance;
        if (axis === 'Z') {
            if (target[2] < limits.minZ || target[2] > limits.maxZPosition) throw new Error(`Z jog would exceed machine travel ${limits.minZ}..${limits.maxZPosition} mm.`);
        } else validateMachineTarget({ x: target[0], y: target[1] }, limits);
        await machine.setBusy(true, `Jog ${axis}`);
        await sendAndWait(`G21 G91 G0 ${axis}${(sign * distance).toFixed(3)}`);
        await waitIdle(); await sendAndWait('G90');
        setNotice(`Jogged ${axis} ${sign > 0 ? '+' : '−'}${distance} mm. Probe the selected WPOS origin when positioned.`, 'success');
    } catch (error) {
        try { await sendAndWait('G90', 5000); } catch { /* preserve the original motion error */ }
        setNotice(error.message, 'error');
    } finally {
        state.busy = false;
        try { await machine.setBusy(false); } catch { /* disconnected */ }
        await refreshUi();
    }
}

async function startContinuousJog(axis, sign) {
    if (state.busy || !state.controllerHomed) return;
    invalidateWposOrigin('Machine jogged. Probe the selected WPOS origin again before calibration.');
    state.busy = true; await refreshUi();
    try {
        const snapshot = await statusSnapshot();
        if (snapshot.state !== 'Idle') throw new Error(`Jogging requires an idle machine (current state: ${snapshot.state}).`);
        const limits = await readTravelLimits();
        const index = { X: 0, Y: 1, Z: 2 }[axis];
        const travel = axis === 'X' ? { min: limits.minX, max: limits.maxXPosition } : axis === 'Y' ? { min: limits.minY, max: limits.maxYPosition } : { min: limits.minZ, max: limits.maxZPosition };
        const distance = Math.abs((sign > 0 ? travel.max : travel.min) - snapshot.mpos[index]) - 0.1;
        if (!Number.isFinite(distance) || distance <= 0.1) throw new Error(`${axis} is already at its machine travel limit.`);
        await machine.setBusy(true, `Continuous jog ${axis}`);
        const jog = state.continuousJog = { stopRequested: false };
        await sendAndWait(`$J=G21 G91 ${axis}${(sign * distance).toFixed(3)} F500`, 10000);
        setNotice(`Continuously jogging ${axis} ${sign > 0 ? '+' : '−'}. Release the control to stop.`);
        while (!jog.stopRequested) await pause(40);
        await machine.command('gcode', '[\\x85]');
        await waitIdle(); await sendAndWait('G90');
        setNotice('Continuous jog stopped. Probe the selected WPOS origin again before calibration.', 'success');
    } catch (error) { await logCalibration(`CONTINUOUS JOG ERROR: ${error.message}`); setNotice(error.message, 'error'); }
    finally {
        state.continuousJog = null; state.busy = false;
        try { await machine.setBusy(false); } catch { /* disconnected */ }
        await refreshUi();
    }
}

function stopContinuousJog() {
    if (state.continuousJog) state.continuousJog.stopRequested = true;
}

async function probeWposOrigin() {
    if (state.busy || !state.project || !state.controllerHomed) return;
    state.probedOrigin = null;
    state.busy = true; await refreshUi(); setNotice('Checking the origin position and Z travel…');
    try {
        const initial = await statusSnapshot();
        if (initial.state !== 'Idle') throw new Error(`Probe WPOS origin requires an idle machine (current state: ${initial.state}).`);
        if (!await showProbeSignalDialog()) throw new Error('WPOS origin probe canceled before motion.');
        const limits = await readTravelLimits();
        validateMachineTarget({ x: initial.mpos[0], y: initial.mpos[1] }, limits);
        const modal = await machine.query('$G', { until: 'ok-or-error', timeout: 8000, maxLines: 30 });
        await logCalibration(`RX $G before WPOS touch-off: ${JSON.stringify(modal)}`);
        const gcLine = modal.lines.find((line) => /^\[GC:/i.test(line));
        const activeWcs = gcLine?.match(/(?:^|\s)(G5[4-9])(?:\s|\])/i)?.[1]?.toUpperCase();
        if (activeWcs !== 'G54') throw new Error(`Select G54 in gSender before probing the WPOS origin. Active coordinate system: ${activeWcs ?? 'unknown'}.`);
        const settings = currentSettings();
        validateSettings(settings, limits);
        await logCalibration('WPOS origin probe method=' + settings.probeMode + (settings.probeMode === 'fast' ? ' (single fast touch).' : ' (fast touch plus slow repeat).'));
        if (initial.mpos[2] < limits.minZ || initial.mpos[2] > limits.maxZPosition) throw new Error(`Current machine Z${initial.mpos[2].toFixed(3)} is outside the reported Z travel ${limits.minZ}..${limits.maxZPosition} mm.`);
        if (settings.surfaceType === 'conductive') await confirmUser('Attach the conductive probe clip to the material at the selected work origin.', 'Prepare conductive probe', 'Clip is attached');
        if (settings.surfaceType === 'puck') await confirmUser('Place the probe puck at the selected work origin.', 'Place probe puck at origin', 'Puck is in place');
        const ready = await statusSnapshot();
        if (ready.state !== 'Idle' || ready.mpos.some((value, index) => Math.abs(value - initial.mpos[index]) > 0.05)) {
            throw new Error('Machine position changed while preparing the origin probe. Return to the selected origin and try again.');
        }
        const retractDirection = limits.zHomePositive ? 1 : -1;
        const homeZLimit = limits.zHomePositive ? limits.maxZPosition : limits.minZ;
        const requestedProbeStartMachineZ = ready.mpos[2] + retractDirection * settings.fullRetract;
        const probeStartMachineZ = round(limits.zHomePositive
            ? Math.min(requestedProbeStartMachineZ, homeZLimit)
            : Math.max(requestedProbeStartMachineZ, homeZLimit));
        if (probeStartMachineZ < limits.minZ || probeStartMachineZ > limits.maxZPosition) {
            throw new Error(`Cannot back Z off by the configured Full Retract Height (${settings.fullRetract.toFixed(3)} mm) before probing: machine Z${probeStartMachineZ.toFixed(3)} would be outside travel ${limits.minZ}..${limits.maxZPosition} mm. Jog Z farther from its home end, then try again.`);
        }
        await machine.setBusy(true, 'Back Z off, then probe WPOS origin');
        const actualBackoff = Math.abs(probeStartMachineZ - ready.mpos[2]);
        await logCalibration(`WPOS origin pre-probe back-off: machine Z${ready.mpos[2].toFixed(3)} to Z${probeStartMachineZ.toFixed(3)} (${actualBackoff.toFixed(3)} mm toward the Z home end${actualBackoff + 0.001 < settings.fullRetract ? '; limited by the homed Z travel boundary' : ''}).`);
        if (actualBackoff > 0.001) { await sendAndWait(`G90 G53 G0 Z${probeStartMachineZ.toFixed(3)}`); await waitIdle(); }
        const backedOff = actualBackoff > 0.001 ? await statusSnapshot() : ready;
        if (backedOff.state !== 'Idle' || backedOff.mpos.slice(0, 2).some((value, index) => Math.abs(value - ready.mpos[index]) > 0.05)
            || Math.abs(backedOff.mpos[2] - probeStartMachineZ) > 0.1) {
            throw new Error('Machine did not reach the expected safe Z height before the WPOS origin probe.');
        }
        const probeContact = await probeAt({ ...settings, retract: SHORT_RETRACT_MM }, { x: backedOff.mpos[0], y: backedOff.mpos[1] }, 0, 1, limits, backedOff.mpos[2]);
        await sendAndWait('G90');
        const stoppedAtContact = await waitIdle();
        if (stoppedAtContact.state !== 'Idle'
            || stoppedAtContact.mpos.slice(0, 2).some((value, index) => Math.abs(value - probeContact[['x', 'y'][index]]) > 0.1)) {
            throw new Error('Could not confirm the stopped machine position after the WPOS origin probe.');
        }
        const probeReportDelta = stoppedAtContact.mpos[2] - probeContact.machineZ;
        if (Math.abs(probeReportDelta) > 0.05) {
            await logCalibration(`WPOS origin probe report Z${probeContact.machineZ.toFixed(3)} differs from stopped MPos Z${stoppedAtContact.mpos[2].toFixed(3)} by ${probeReportDelta.toFixed(3)} mm; using stopped MPos for G54 touch-off and retract.`);
        }
        const contact = {
            ...probeContact,
            x: stoppedAtContact.mpos[0],
            y: stoppedAtContact.mpos[1],
            machineZ: stoppedAtContact.mpos[2],
        };
        const corner = selectedWposOrigin();
        const mapOrigin = mapFrontLeftFromWposOrigin({ x: contact.x, y: contact.y }, corner, settings.lengthX, settings.lengthY, limits.directionX, limits.directionY);
        const retractMachineZ = contact.machineZ + (limits.zHomePositive ? 1 : -1) * settings.fullRetract;
        if (retractMachineZ < limits.minZ || retractMachineZ > limits.maxZPosition) {
            await sendAndWait(`G91 G0 Z${limits.zHomePositive ? SHORT_RETRACT_MM : -SHORT_RETRACT_MM}`); await waitIdle(); await sendAndWait('G90');
            throw new Error(`Full Retract Height places machine Z at ${retractMachineZ.toFixed(3)} mm, outside Z travel ${limits.minZ}..${limits.maxZPosition} mm. The probe was backed off ${SHORT_RETRACT_MM} mm.`);
        }
        await logCalibration(`WPOS origin touch: corner=${corner}; contact machine X${contact.x.toFixed(3)} Y${contact.y.toFixed(3)} Z${contact.machineZ.toFixed(3)}; fixed short retract=${SHORT_RETRACT_MM} mm; full retract target machine Z${retractMachineZ.toFixed(3)}.`);
        await sendAndWait('G21 G90 G10 L20 P1 X0 Y0 Z0');
        await waitIdle();
        await sendAndWait(`G90 G53 G0 Z${retractMachineZ.toFixed(3)}`); await waitIdle();
        let originStatus = null;
        for (let attempt = 0; attempt < 20; attempt += 1) {
            originStatus = await controllerSnapshot();
            if (originStatus.state === 'Alarm') throw new Error('Controller entered Alarm while setting WPOS zero. Resolve the alarm in gSender before continuing.');
            if (originStatus.state === 'Idle' && originStatus.wpos?.length >= 3 && originStatus.wpos.slice(0, 3).every(Number.isFinite)
                && originStatus.wpos.slice(0, 3).every((value, index) => Math.abs(value - [0, 0, settings.fullRetract][index]) <= 0.1)
                && originStatus.mpos.slice(0, 2).every((value, index) => Math.abs(value - [contact.x, contact.y][index]) <= 0.1)
                && Math.abs(originStatus.mpos[2] - retractMachineZ) <= 0.1) break;
            await pause(250);
        }
        const expectedOriginMpos = [contact.x, contact.y, retractMachineZ];
        const expectedOriginWpos = [0, 0, settings.fullRetract];
        const formatPosition = (position) => position?.map((value) => Number.isFinite(value) ? Number(value).toFixed(3) : 'invalid').join(', ') ?? 'unavailable';
        await logCalibration(`WPOS origin retract verification: state=${originStatus?.state ?? 'unavailable'}; probe mode=${settings.probeMode}; expected WPOS=${formatPosition(expectedOriginWpos)}; reported WPOS=${formatPosition(originStatus?.wpos)}; expected MPos=${formatPosition(expectedOriginMpos)}; reported MPos=${formatPosition(originStatus?.mpos)}; tolerance WPOS XY/Z=0.100/0.100 mm, MPos XY/Z=0.100/0.100 mm.`);
        if (!originStatus || originStatus.state !== 'Idle' || !originStatus.wpos || originStatus.wpos.length < 3
            || originStatus.wpos.slice(0, 3).some((value, index) => !Number.isFinite(value) || Math.abs(value - [0, 0, settings.fullRetract][index]) > 0.1)
            || originStatus.mpos.slice(0, 2).some((value, index) => Math.abs(value - [contact.x, contact.y][index]) > 0.1)
            || Math.abs(originStatus.mpos[2] - retractMachineZ) > 0.1) throw new Error(`Controller did not confirm G54 origin and retract. State ${originStatus?.state ?? 'unavailable'}; expected WPOS ${formatPosition(expectedOriginWpos)}, reported ${formatPosition(originStatus?.wpos)}; expected MPos ${formatPosition(expectedOriginMpos)}, reported ${formatPosition(originStatus?.mpos)}.`);
        state.wposOrigin = { corner, mpos: originStatus.mpos.map(round), surfaceMachineZ: contact.machineZ, surfaceZ: contact.z };
        state.probedOrigin = structuredClone(state.wposOrigin);
        state.origin = mapOrigin;
        state.project.mapOrigin = mapOrigin;
        state.project.mapAlignment = corner;
        if (state.project.contour) {
            state.project.probePoints = makeContourProbePoints({ polygon: state.project.contour, bounds: state.project.bounds, originX: mapOrigin.x, originY: mapOrigin.y, pointsX: settings.pointsX, pointsY: settings.pointsY, directionX: limits.directionX, directionY: limits.directionY });
            state.project.contourMachine = state.project.contour.map((p) => ({ x: mapOrigin.x + limits.directionX * (p.x - state.project.bounds.minX), y: mapOrigin.y + limits.directionY * (p.y - state.project.bounds.minY) }));
        }
        $('machineZeroX').value = contact.x.toFixed(3); $('machineZeroY').value = contact.y.toFixed(3);
        await saveSettings();
        setNotice(`WPOS origin probed and G54 X0 Y0 Z0 set. Full retract is +${settings.fullRetract.toFixed(1)} mm.`, 'success');
    } catch (error) { renderProbeSignalStatus(error.message); await logCalibration(`WPOS ORIGIN ERROR: ${error.message}`); setNotice(error.message, 'error'); }
    finally { state.busy = false; try { await machine.setBusy(false); } catch { /* disconnected */ } await refreshUi(); }
}

async function goToWposOrigin() {
    if (state.busy || !state.controllerHomed || !state.probedOrigin) return;
    state.busy = true;
    await refreshUi();
    setNotice('Returning to the probed WPOS origin…');
    try {
        const initial = await statusSnapshot();
        if (initial.state !== 'Idle') throw new Error(`Returning to the origin requires an idle machine (current state: ${initial.state}).`);
        const limits = await readTravelLimits();
        const target = state.probedOrigin;
        const targetXY = validateMachineTarget({ x: target.mpos[0], y: target.mpos[1] }, limits);
        const zDirection = limits.zHomePositive ? 1 : -1;
        const retractZ = round(target.surfaceMachineZ + zDirection * n('fullRetract'));
        if (retractZ < limits.minZ || retractZ > limits.maxZPosition) {
            throw new Error(`Full Retract Height puts the probed origin at machine Z${retractZ.toFixed(3)}, outside Z travel ${limits.minZ}..${limits.maxZPosition} mm.`);
        }
        const currentClearance = (initial.mpos[2] - target.surfaceMachineZ) * zDirection;
        await machine.setBusy(true, 'Return to probed WPOS origin');
        if (currentClearance < n('fullRetract') - 0.05) {
            await sendAndWait(`G90 G53 G0 Z${retractZ.toFixed(3)}`);
            await waitIdle();
        }
        await moveXYWithProbeGuard(`G90 G53 G0 X${targetXY.x.toFixed(3)} Y${targetXY.y.toFixed(3)}`, 'back to the probed WPOS origin');
        const arrived = await statusSnapshot();
        if (arrived.mpos.slice(0, 2).some((value, index) => Math.abs(value - [targetXY.x, targetXY.y][index]) > 0.1)) {
            throw new Error('Controller did not confirm arrival at the probed WPOS origin.');
        }
        setNotice(`Returned to the probed WPOS origin at machine X${targetXY.x.toFixed(3)} Y${targetXY.y.toFixed(3)}.`, 'success');
    } catch (error) {
        await logCalibration(`GO TO ORIGIN ERROR: ${error.message}`);
        setNotice(error.message, 'error');
    } finally {
        state.busy = false;
        try { await machine.setBusy(false); } catch { /* connection may have closed */ }
        await refreshUi();
    }
}


async function useManualMapArea() {
    if (state.busy || state.analyzingProject) return;
    try {
        const context = await machine.getContext();
        if (!context?.connected) throw new Error('Connect to the CNC before setting a manual map area.');
        const limits = await readTravelLimits();
        const geometry = readProjectGeometry();
        validateProjectGeometry(geometry);
        const bounds = { minX: 0, minY: 0, maxX: geometry.lengthX, maxY: geometry.lengthY };
        const settings = { ...currentSettings(), ...geometry };
        const mapOrigin = computeProjectMapOrigin(settings, limits, 'zero');
        $('fileZeroX').value = '0';
        $('fileZeroY').value = '0';
        $('machineZeroX').value = mapOrigin.x.toFixed(3);
        $('machineZeroY').value = mapOrigin.y.toFixed(3);
        state.file = null;
        state.project = { bounds, limits, settings, mapOrigin, mapAlignment: 'zero', mappingMode: 'rectangle', manual: true };
        state.origin = null;
        state.wposOrigin = null;
        renderContourPreview();
        renderProjectSummary();
        $('fileLabel').textContent = 'Manual rectangular map area';
        $('projectStatus').textContent = 'Manual area is ready. Home, position the probe, and calibrate. Import a project later to compensate it.';
        $('projectStatus').className = 'success';
        await storage.set('settings', settings);
        await refreshUi();
    } catch (error) {
        $('projectStatus').textContent = error.message;
        $('projectStatus').className = 'error';
    }
}

async function analyzeProjectFile(file = state.file) {
    if (state.busy || state.analyzingProject) return;
    if (!file) {
        state.file = null;
        state.project = null;
        state.wposOrigin = null;
        renderContourPreview();
        state.origin = null;
        $('fileLabel').textContent = 'No project selected.';
        $('projectSummary').textContent = '';
        $('projectStatus').textContent = 'Import a G-code project to calculate its map area.';
        $('projectStatus').className = '';
        setApplyStatus('');
        await refreshUi();
        return;
    }
    state.file = file;
    state.project = null;
    state.wposOrigin = null;
    state.origin = null;
    state.analyzingProject = true;
    setApplyStatus('');
    $('projectStatus').className = '';
    $('projectStatus').textContent = 'Reading project bounds and CNC travel limits…';
    $('projectSummary').textContent = '';
    $('fileLabel').textContent = `${file.name} · ${(file.size / 1024).toFixed(1)} KB`;
    for (const id of ['lengthX', 'lengthY', 'pointsX', 'pointsY']) $(id).value = '';
    await refreshUi();
    try {
        const source = await file.text();
        const bounds = parseAbsoluteXYBounds(source);
        const contours = parseClosedContours(source);
        let contour = contours[0] ?? null;
        let mappingMode = 'contour';
        const hasDisconnectedContours = contour && contours.slice(1).some((candidate) =>
            candidate.some((point) => !pointInPolygon(point, contour)));
        if (!contour || hasDisconnectedContours) {
            const useRectangle = await confirmRectangleFallback(contour
                ? {
                    title: 'Multiple separated outlines detected',
                    message: `This file has closed outlines outside its largest perimeter. Use a rectangular probe grid across the complete file bounds X${bounds.minX.toFixed(3)}..${bounds.maxX.toFixed(3)} mm and Y${bounds.minY.toFixed(3)}..${bounds.maxY.toFixed(3)} mm? This covers every block and also probes the gaps between them; confirm the full rectangle is safe for your setup.`,
                    button: 'Use full file-bounds rectangle',
                }
                : undefined);
            if (!useRectangle) {
                const message = 'Analysis canceled. Choose rectangle mapping to cover the complete file bounds.';
                state.project = null;
                $('projectStatus').textContent = message;
                $('projectStatus').className = '';
                setNotice(message);
                return;
            }
            contour = null;
            mappingMode = 'rectangle';
        }
        const context = await machine.getContext();
        if (!context?.connected) throw new Error('Connect to the CNC in gSender, then click “Check project and machine limits” to read $130/$131/$132.');
        const limits = await readTravelLimits();
        const settings = computeProjectMapSettings(bounds, limits);
        const mapOrigin = computeProjectMapOrigin(settings, limits, 'zero');
        $('fileZeroX').value = bounds.minX.toFixed(3);
        $('fileZeroY').value = bounds.minY.toFixed(3);
        $('machineZeroX').value = mapOrigin.x.toFixed(3);
        $('machineZeroY').value = mapOrigin.y.toFixed(3);
        state.project = { bounds, limits, settings, mapOrigin, mapAlignment: 'zero', contour, mappingMode };
        state.origin = null;
        state.wposOrigin = null;
        renderContourPreview();
        if (contour) {
            state.project.probePoints = makeContourProbePoints({ polygon: contour, bounds, originX: mapOrigin.x, originY: mapOrigin.y, pointsX: settings.pointsX, pointsY: settings.pointsY, directionX: limits.directionX, directionY: limits.directionY });
            state.project.contourMachine = contour.map((point) => ({ x: mapOrigin.x + limits.directionX * (point.x - bounds.minX), y: mapOrigin.y + limits.directionY * (point.y - bounds.minY) }));
        }
        for (const id of ['lengthX', 'lengthY', 'pointsX', 'pointsY']) $(id).value = String(settings[id]);
        await storage.set('settings', currentSettings());
        renderProjectSummary();
        const applyOrigin = mapCoversProject() ? { x: state.map.originX, y: state.map.originY } : mapOrigin;
        setNotice(`Project analysis passed. The project minimum X/Y will align to probe-grid origin X${applyOrigin.x.toFixed(3)} Y${applyOrigin.y.toFixed(3)} when applying the map.`, 'success');
    } catch (error) {
        state.project = null;
        renderContourPreview();
        $('projectStatus').textContent = error.message;
        $('projectStatus').className = 'error';
        setNotice(error.message, 'error');
    } finally {
        state.analyzingProject = false;
        await refreshUi();
    }
}

async function calibrate() {
    if (state.busy || !state.origin) return;
    if (!state.wposOrigin) {
        setNotice('Probe the selected WPOS origin before starting calibration.', 'error');
        return;
    }
    if (!state.controllerHomed || !Number.isFinite(state.homeMachineZ)) {
        setNotice('Confirm homing in gSender or click Home machine before starting calibration.', 'error');
        return;
    }
    state.busy = true; state.stopRequested = false;
    await logCalibration('--- File First calibration started ---');
    $('calibrationProgress').hidden = false; $('progress').value = 0; $('progressPercent').textContent = '0%';
    renderProbeReadings();
    await refreshUi(); setNotice('Reading controller travel limits and validating the complete grid…');
    try {
        const initialStatus = await statusSnapshot();
        if (initialStatus.state !== 'Idle') throw new Error(`Machine must be idle before calibration (current state: ${initialStatus.state}).`);
        const settings = currentSettings();
        const limits = await readTravelLimits();
        await logCalibration('Probe method=' + settings.probeMode + (settings.probeMode === 'fast' ? ' (single fast touch)' : ' (fast touch plus slow repeat)') + '.');
        validateSettings(settings, limits);
        if (initialStatus.mpos[2] < limits.minZ - 0.1 || initialStatus.mpos[2] > limits.maxZPosition + 0.1) throw new Error(`Current machine Z${initialStatus.mpos[2].toFixed(3)} is outside the reported Z travel ${limits.minZ}..${limits.maxZPosition} mm.`);
        const grid = state.project.mappingMode === 'contour'
            ? state.project.probePoints.map((point, index) => ({ ...point, ix: index, iy: 0 }))
                : validateMap({ originX: state.origin.x, originY: state.origin.y, lengthX: settings.lengthX, lengthY: settings.lengthY, pointsX: settings.pointsX, pointsY: settings.pointsY }, limits).flat();
        if (grid.some((point) => point.x < limits.minX || point.y < limits.minY || point.x > limits.maxXPosition || point.y > limits.maxYPosition)) throw new Error('A generated perimeter or grid probe point falls outside machine travel. Change map alignment or reduce the project area.');
        const flat = grid;
        let checkpoint = state.calibrationCheckpoint;
        let measured;
        let startIndex = 0;
        if (checkpoint) {
            const mismatch = calibrationCheckpointMismatch(checkpoint, settings, flat);
            const action = await chooseCalibrationAction(checkpoint, mismatch);
            if (action === 'cancel') {
                setNotice('Calibration start canceled. Saved progress and the current setup are unchanged.');
                return;
            }
            if (action === 'resume' && !mismatch) {
                measured = checkpoint.samples.slice();
                startIndex = measured.findIndex((sample) => !sample);
                if (startIndex < 0) startIndex = flat.length;
                restoreCalibrationReadings(checkpoint);
                await logCalibration(`Resuming saved calibration ${checkpoint.completedCount}/${flat.length} points at point ${Math.min(startIndex + 1, flat.length)}/${flat.length}.`);
            } else {
                await clearCalibrationCheckpoint(checkpoint);
                checkpoint = null;
            }
        }
        if (!checkpoint) {
            checkpoint = {
                version: 1,
                scanId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
                createdAt: new Date().toISOString(),
                settings: { ...settings },
                wposOrigin: structuredClone(state.wposOrigin),
                homeMachineZ: state.homeMachineZ,
                planSignature: scanPlanSignature(flat),
                totalPoints: flat.length,
                completedCount: 0,
                referenceZ: null,
            };
            measured = Array(flat.length).fill(null);
            await storage.set(calibrationProgressKey, checkpoint);
            state.calibrationCheckpoint = { ...checkpoint, samples: measured };
            state.calibrationReadings = [];
            state.calibrationReadingCount = 0;
            renderCalibrationCheckpoint();
            renderProbeReadings();
        }
        $('progress').value = startIndex / flat.length;
        $('progressPercent').textContent = `${Math.round((startIndex / flat.length) * 100)}%`;
        if (settings.surfaceType === 'conductive') {
            await confirmUser(startIndex
                ? `Resume at saved point ${startIndex + 1} of ${flat.length}. Attach the probe clip to the material and keep it connected during the calibration.`
                : 'Attach the probe clip to the conductive work surface for the calibration.', 'Prepare conductive probe', 'Clip is attached');
        }
        await machine.setBusy(true, 'Surface height-map calibration');
        const retractMachineZ = state.wposOrigin.surfaceMachineZ + (limits.zHomePositive ? 1 : -1) * settings.fullRetract;
        if (retractMachineZ < limits.minZ || retractMachineZ > limits.maxZPosition) throw new Error(`Full Retract Height places machine Z at ${retractMachineZ.toFixed(3)} mm, outside Z travel ${limits.minZ}..${limits.maxZPosition} mm.`);
        setNotice(`Retracting to WPOS +${settings.fullRetract.toFixed(1)} mm before moving to the first probe point…`);
        await sendAndWait(`G90 G53 G0 Z${retractMachineZ.toFixed(3)}`);
        await waitIdle();
        let firstZ = Number.isFinite(checkpoint.referenceZ) ? checkpoint.referenceZ : null;
        for (let index = startIndex; index < flat.length; index += 1) {
            if (state.stopRequested) break;
            const point = flat[index];
            const nextPoint = flat[index + 1];
            const directionNote = index === 0
                ? ` Using $23=${limits.homingMask}: map direction ${limits.directionX > 0 ? '+X' : '−X'}/${limits.directionY > 0 ? '+Y' : '−Y'}; next point ${nextPoint ? `X${nextPoint.x.toFixed(3)} Y${nextPoint.y.toFixed(3)}` : 'none'}.`
                : '';
            setNotice(`Moving to map point ${index + 1}/${flat.length}: X${point.x.toFixed(3)} Y${point.y.toFixed(3)}.${directionNote} Keep hands clear.`);
            if (state.stopRequested) break;
            await moveXYWithProbeGuard(`G90 G53 G0 X${point.x.toFixed(3)} Y${point.y.toFixed(3)}`, `to point ${index + 1}/${flat.length}`);
            const pointStart = await statusSnapshot();
            if (state.stopRequested) break;
            if (settings.surfaceType === 'puck') await promptPuck(point, index, flat.length);
            if (state.stopRequested) break;
            const probe = await probeAt(settings, point, index, flat.length, limits, pointStart.mpos[2]);
            if (firstZ === null) firstZ = probe.z;
            measured[index] = { x: point.x, y: point.y, ix: point.ix, iy: point.iy, z: round(probe.z), machineZ: round(probe.machineZ), kind: point.kind ?? 'grid' };
            await saveCalibrationCheckpointPoint(checkpoint, measured, index, firstZ);
            state.calibrationReadings.unshift({ x: point.x, y: point.y, zAbs: probe.machineZ, zOffset: round(probe.z - firstZ) });
            state.calibrationReadingCount += 1;
            if (state.calibrationReadings.length > 10) state.calibrationReadings.pop();
            renderProbeReadings();
            if ((limits.zHomePositive && retractMachineZ < probe.machineZ - 0.1) || (!limits.zHomePositive && retractMachineZ > probe.machineZ + 0.1)) {
                await sendAndWait(`G91 G0 Z${limits.zHomePositive ? SHORT_RETRACT_MM : -SHORT_RETRACT_MM}`); await waitIdle(); await sendAndWait('G90');
                throw new Error(`The probe contact at point ${index + 1} is above the configured Full Retract target. Increase Full Retract Height; the probe was backed off ${SHORT_RETRACT_MM} mm.`);
            }
            setNotice(`Probe complete at point ${index + 1}/${flat.length} (X${point.x.toFixed(3)} Y${point.y.toFixed(3)}). Retracting to WPOS +${settings.fullRetract.toFixed(1)} mm…`);
            await sendAndWait(`G90 G53 G0 Z${retractMachineZ.toFixed(3)}`);
            await waitIdle();
            setNotice(`Point ${index + 1}/${flat.length} saved. Retract complete; moving to the next point…`);
            $('progress').value = (index + 1) / flat.length;
            $('progressPercent').textContent = `${Math.round(((index + 1) / flat.length) * 100)}%`;
        }
        if (state.stopRequested) throw new Error('Calibration stopped at a point boundary. Completed probe points are saved and can be resumed after rehoming and probing the same WPOS origin.');
        if (measured.length !== flat.length || measured.some((sample) => !Number.isFinite(sample?.z))) throw new Error('Calibration ended with missing measurements. Completed points are saved and can be resumed.');
        state.map = {
            originX: state.origin.x, originY: state.origin.y,
            directionX: limits.directionX, directionY: limits.directionY,
            lengthX: settings.lengthX, lengthY: settings.lengthY,
            pointsX: settings.pointsX, pointsY: settings.pointsY,
            maxX: limits.maxXPosition, maxY: limits.maxYPosition, minX: limits.minX, minY: limits.minY,
            mapAlignment: state.wposOrigin.corner,
            wposOriginCorner: state.wposOrigin.corner,
            wposOriginMachine: state.wposOrigin.mpos,
            fullMachineCoverage: true,
            surfaceType: settings.surfaceType, puckThickness: settings.puckThickness,
            referenceZ: round(state.wposOrigin.surfaceZ), z: state.project.mappingMode === 'rectangle' ? Array.from({ length: settings.pointsY }, (_, iy) => Array.from({ length: settings.pointsX }, (_, ix) => measured.find((sample) => sample.ix === ix && sample.iy === iy)?.z)) : [],
            samples: state.project.mappingMode === 'contour' ? measured : null,
            contourMachine: state.project.mappingMode === 'contour' ? state.project.contourMachine : null,
            createdAt: new Date().toISOString(),
        };
        await storage.set('heightMap', state.map);
        await clearCalibrationCheckpoint(checkpoint);
        await storage.delete('stlExport');
        state.stlExport = null;
        renderStlExport();
        $('stlStatus').textContent = '';
        $('copyStlStatus').textContent = '';
        setNotice(`Calibration saved (${flat.length} points${state.project.mappingMode === 'contour' ? ', including perimeter and interior grid samples' : ''}).`);
    } catch (err) {
        await logCalibration(`CALIBRATION ERROR: ${err.message}`);
        setNotice(err.message, 'error');
    } finally {
        $('calibrationProgress').hidden = true; state.busy = false;
        try { await machine.setBusy(false); } catch { /* machine disconnected during cleanup */ }
        await refreshUi();
    }
}

async function compensateFile() {
    if (!state.file || !state.map || state.busy) return;
    setApplyStatus('Preparing compensated copy…');
    try {
        const snapshot = await statusSnapshot();
        if (snapshot.state !== 'Idle') throw new Error('Stop the machine and wait for Idle before aligning G54 for a file.');
        const modal = await machine.query('$G', { until: 'ok-or-error', timeout: 5000, maxLines: 20 });
        const modalLine = modal.lines.find((line) => /^\[GC:/i.test(line));
        const activeWcs = modalLine?.match(/(?:^|\s)(G5[4-9])(?:\s|\])/i)?.[1]?.toUpperCase();
        if (!activeWcs) throw new Error('Could not determine the active work coordinate system from $G.');
        const source = await state.file.text();
        const bounds = parseAbsoluteXYBounds(source);
        if (activeWcs !== 'G54') throw new Error(`Select G54 in gSender before applying the map. The active coordinate system is ${activeWcs}.`);
        const offsets = await readCoordinateOffsets('G54');
        const oldG54 = offsets.G54;
        const g92 = offsets.G92;
        const mode = $('workZeroMode').value;
        let outputSource = source;
        let targetG54;
        if (mode === 'rebase') {
            const zeroX = Number($('fileZeroX').value), zeroY = Number($('fileZeroY').value);
            if (![zeroX, zeroY].every(Number.isFinite)) throw new Error('Enter a valid file X/Y work-zero point.');
            // A file zero is a coordinate reference. It can lie outside the cut
            // outline. The compensated toolpath is checked against the map below.
            outputSource = rebaseGcodeCoordinates(source, zeroX, zeroY);
            targetG54 = { x: Number((state.map.originX + (state.map.directionX ?? 1) * (zeroX - bounds.minX) - g92[0]).toFixed(4)), y: Number((state.map.originY + (state.map.directionY ?? 1) * (zeroY - bounds.minY) - g92[1]).toFixed(4)) };
        } else {
            const zeroX = Number($('fileZeroX').value), zeroY = Number($('fileZeroY').value);
            const machineX = Number($('machineZeroX').value), machineY = Number($('machineZeroY').value);
            if (![zeroX, zeroY, machineX, machineY].every(Number.isFinite)) throw new Error('Enter valid file-zero and machine-coordinate X/Y values.');
            if (machineX < (state.map.minX ?? 0) || machineY < (state.map.minY ?? 0) || machineX > state.map.maxX || machineY > state.map.maxY) throw new Error('Selected machine origin is outside the calibrated machine travel.');
            targetG54 = { x: Number((machineX - zeroX - g92[0]).toFixed(4)), y: Number((machineY - zeroY - g92[1]).toFixed(4)) };
        }
        const targetWorkOffset = { x: targetG54.x + g92[0], y: targetG54.y + g92[1] };
        if (!state.map.fullMachineCoverage && (bounds.maxX - bounds.minX > state.map.lengthX + 1e-6 || bounds.maxY - bounds.minY > state.map.lengthY + 1e-6)) {
            throw new Error(`Toolpath size ${ (bounds.maxX - bounds.minX).toFixed(3) } × ${ (bounds.maxY - bounds.minY).toFixed(3) } mm is larger than the mapped area ${state.map.lengthX} × ${state.map.lengthY} mm.`);
        }
        // Preflight before updating the persistent controller offset, so invalid or
        // unsupported files cannot leave G54 changed without a usable output file.
        const compensated = compensateGcode(outputSource, state.map, targetWorkOffset, 'G54', null);
        const output = [
            '(Retract to machine Z0 before positioning to the file start)',
            'G21 G90 G53 G0 Z0',
            compensated,
        ].join('\n');
        const offsetChanged = Math.abs(oldG54[0] - targetG54.x) > 0.0001 || Math.abs(oldG54[1] - targetG54.y) > 0.0001;
        if (offsetChanged) {
            const accepted = await confirmG54Alignment(bounds, oldG54, targetG54);
            if (!accepted) {
                setApplyStatus('Canceled. No compensated file was loaded.');
                return;
            }
            const command = `G21 G10 L2 P1 X${targetG54.x.toFixed(4)} Y${targetG54.y.toFixed(4)}`;
            await sendAndWait(command, 10000);
            const updated = await readCoordinateOffsets('G54');
            if (Math.abs(updated.G54[0] - targetG54.x) > 0.001 || Math.abs(updated.G54[1] - targetG54.y) > 0.001) {
                throw new Error(`Controller accepted the G54 update but readback did not match. Expected X${targetG54.x.toFixed(3)} Y${targetG54.y.toFixed(3)}; received X${updated.G54[0].toFixed(3)} Y${updated.G54[1].toFixed(3)}. No compensated file was loaded.`);
            }
        }
        const outputName = state.file.name.replace(/(\.[^.]+)?$/, '-heightmapped$1');
        await gcode.loadToVisualizer(output, outputName);
        try {
            await navigation.navigateToCarve();
            setApplyStatus('Loaded ' + outputName + ' into the visualizer and opened Carve for review. No job was started.', 'success');
        } catch {
            setApplyStatus('Loaded ' + outputName + ' into the visualizer. Open Carve to review the copy. No job was started.', 'success');
        }
        setApplyStatus(`Loaded “${outputName}” into the visualizer. Open Carve to review the copy.`, 'success');
    } catch (err) { setApplyStatus(err.message, 'error'); }
}

async function start() {
    try {
        machine.onParsed('probe-report', receiveProbeReport);
        machine.onParsed('probe-motion-status', receiveProbeMotionStatus);
        populateSettings(await storage.get('settings', DEFAULTS));
        calibrationLog = await storage.get(calibrationLogKey, []);
        if (!Array.isArray(calibrationLog)) calibrationLog = [];
        $('calibrationLog').value = calibrationLog.join('\n');
        updateWorkZeroVisibility();
        state.map = await storage.get('heightMap', null);
        state.stlExport = await storage.get('stlExport', null);
        state.calibrationCheckpoint = await readCalibrationCheckpoint();
        renderStlExport();
        renderCalibrationCheckpoint();
        $('exaggeration').addEventListener('input', drawSurfaceMap);
        $('copyCalibrationLog').addEventListener('click', async () => {
            try { await navigator.clipboard.writeText(calibrationLog.join('\n')); setNotice('Calibration log copied.', 'success'); }
            catch { $('calibrationLog').focus(); $('calibrationLog').select(); setNotice('Clipboard access failed. The log is selected; press Ctrl+C to copy it.'); }
        });
        if (window.ResizeObserver) new ResizeObserver(drawSurfaceMap).observe($('surfaceCanvas'));
        for (const id of fields) {
            const geometryField = ['lengthX', 'lengthY', 'pointsX', 'pointsY'].includes(id);
            $(id).addEventListener('change', geometryField ? updateProjectGeometry : saveSettings);
        }
        for (const id of ['machineZeroX', 'machineZeroY']) $(id).addEventListener('change', saveSettings);
        for (const input of document.querySelectorAll('input[name="surfaceType"]')) input.addEventListener('change', () => {
            updatePuckThicknessVisibility();
            saveSettings();
        });
        for (const input of document.querySelectorAll('input[name="probeMode"]')) input.addEventListener('change', saveSettings);
        for (const input of document.querySelectorAll('input[name="wposOrigin"]')) input.addEventListener('change', async () => {
            invalidateWposOrigin('Work origin changed. Jog to the selected point and probe WPOS origin again.');
            await saveSettings();
            await refreshUi();
        });
        $('workZeroMode').addEventListener('change', updateWorkZeroVisibility);
        $('home').addEventListener('click', homeMachine);
        $('probeWpos').addEventListener('click', probeWposOrigin);
        $('gotoXY').addEventListener('click', openGotoXYDialog);
        $('cancelGotoXY').addEventListener('click', () => $('gotoXYDialog').close());
        $('confirmGotoXY').addEventListener('click', goToXYFromDialog);
        $('gotoX').addEventListener('input', updateGotoXYValidation);
        $('gotoY').addEventListener('input', updateGotoXYValidation);
        $('gotoOrigin').addEventListener('click', goToWposOrigin);
        const jogButtons = { jogYPlus: ['Y', 1], jogXMinus: ['X', -1], jogXPlus: ['X', 1], jogYMinus: ['Y', -1], jogZPlus: ['Z', 1], jogZMinus: ['Z', -1] };
        for (const [id, [axis, sign]] of Object.entries(jogButtons)) {
            const button = $(id);
            button.addEventListener('click', () => { if ($('jogStep').value !== 'continuous') void jogMachine(axis, sign); });
            button.addEventListener('pointerdown', (event) => { if ($('jogStep').value === 'continuous') { event.preventDefault(); void startContinuousJog(axis, sign); } });
            button.addEventListener('pointerup', stopContinuousJog);
            button.addEventListener('pointercancel', stopContinuousJog);
            button.addEventListener('pointerleave', stopContinuousJog);
        }
        window.addEventListener('blur', stopContinuousJog);
        document.addEventListener('keyup', stopContinuousJog);
        $('calibrate').addEventListener('click', calibrate);
        $('resumeProbe').addEventListener('click', resumePausedCalibration);
        $('stop').addEventListener('click', () => { state.stopRequested = true; state.probeMovePause?.resumeResolve?.(false); state.abortPuck?.(); setNotice('Stop requested. The current controller move/probe will finish; completed points remain saved for resuming.'); });
        $('cancelResumeCalibration').addEventListener('click', () => resolveCalibrationAction('cancel'));
        $('startNewCalibration').addEventListener('click', () => resolveCalibrationAction('new'));
        $('resumeSavedCalibration').addEventListener('click', () => resolveCalibrationAction('resume'));
        $('resumeCalibrationDialog').addEventListener('cancel', (event) => { event.preventDefault(); resolveCalibrationAction('cancel'); });
        $('clearMap').addEventListener('click', async () => { state.map = null; state.stlExport = null; await storage.delete('heightMap'); await storage.delete('stlExport'); renderStlExport(); $('stlStatus').textContent = ''; await refreshUi(); setNotice('Saved height map and STL export deleted.', 'success'); });
        $('exportMapBackup').addEventListener('click', () => exportMapBackup().catch((error) => { $('mapBackupStatus').textContent = error.message; }));
        $('importMapBackup').addEventListener('click', () => $('mapBackupFile').click());
        $('mapBackupFile').addEventListener('change', async (event) => { const selectedFile = event.target.files?.[0]; event.target.value = ''; try { await importMapBackup(selectedFile); } catch (error) { $('mapBackupStatus').textContent = error.message; } });
        $('exportStl').addEventListener('click', exportSurfaceStl);
        $('copyStlText').addEventListener('click', copyStlText);
        $('file').addEventListener('change', (event) => { analyzeProjectFile(event.target.files?.[0] ?? null); });
        $('checkProject').addEventListener('click', () => analyzeProjectFile());
        $('useManualArea').addEventListener('click', useManualMapArea);
        $('compensate').addEventListener('click', compensateFile);
        $('coordinateMode').addEventListener('click', () => {
            state.positionMode = state.positionMode === 'wpos' ? 'mpos' : 'wpos';
            renderMachineDro();
        });
        machine.addListener('controller:state', (_type, controllerState) => {
            updateDroPositions(controllerState?.status);
            if (controllerState?.status?.activeState === 'Idle') state.probeMotionStatus = 'Idle';
            refreshUi();
            if (state.controllerHomed && !Number.isFinite(state.homeMachineZ)
                && controllerState?.status?.activeState === 'Idle') adoptControllerHoming(true);
        });
        machine.addListener('homing:has-homed', (hasHomed) => adoptControllerHoming(hasHomed));
        $('puckDialog').addEventListener('cancel', (event) => { event.preventDefault(); state.abortPuck?.(); });
        await refreshUi();
        try {
            const reduxState = await getReduxState();
            updateDroPositions(reduxState?.controller?.state?.status);
            await refreshUi();
            await adoptControllerHoming(Boolean(reduxState?.controller?.hasHomed));
        } catch (err) {
            setNotice(`Could not read gSender's existing homing state. Use Home machine if needed. ${err.message}`, 'error');
        }
        startNcHandoff();
    } catch (err) { setNotice(`Plugin initialization failed: ${err.message}`, 'error'); }
}

let clearNcHandoff;
function startNcHandoff() {
    clearNcHandoff = subscribeToNcHandoff((record) => {
        const importRecord = () => {
            if (state.busy || state.analyzingProject) {
                window.setTimeout(importRecord, 300);
                return;
            }
            const fileName = String(record.fileName || 'carve-studio.nc').replace(/[\\/:*?"<>|]/g, '_');
            const importedFile = new File([record.gcode], fileName, { type: 'text/plain' });
            setNotice(`Received ${fileName} from Carve Studio. Analyzing it for surface mapping…`);
            void analyzeProjectFile(importedFile).finally(() => {
                if (state.file === importedFile) void clearNcHandoff?.(record.id);
            });
        };
        importRecord();
    });
}


start();
