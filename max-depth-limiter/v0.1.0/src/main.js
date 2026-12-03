import { getReduxState, gcode } from '@sienci/gsender-plugin-sdk';
import { analyzeDepth, limitDepth } from './depth-limit.js';
import './style.css';

const $ = (id) => document.getElementById(id);
const state = {
  sourceText: '',
  sourceName: '',
  analysis: null,
  connected: false,
  activeState: 'Unknown',
  currentWposZ: null,
  stockDepthMm: null,
  maxDepthMm: null,
  reading: false,
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function activeUnits() { return state.analysis?.declaredUnits || 'mm'; }
function unitInfo() { return activeUnits() === 'in' ? { name: 'in', scale: 25.4, step: 0.001 } : { name: 'mm', scale: 1, step: 0.01 }; }
function showStatus(message, type = '') { $('status').textContent = message; $('status').className = type; }
function updateApplyButton() { $('apply').disabled = !state.analysis || !Number.isFinite(state.maxDepthMm) || state.maxDepthMm < 0; }

function positionZ(position) {
  if (Array.isArray(position)) return Number(position[2]);
  if (position && typeof position === 'object') return Number(position.z);
  return NaN;
}

async function controllerSnapshot() {
  const reduxState = await getReduxState();
  const status = reduxState?.controller?.state?.status;
  return {
    connected: Boolean(reduxState?.connection?.isConnected),
    activeState: status?.activeState || 'Unknown',
    // Redux's top-level controller.wpos is normalized to millimeters, including
    // when the firmware reports inches with $13=1. `status.wpos` stays raw.
    wposZ: status?.wpos ? positionZ(reduxState?.controller?.wpos) : NaN,
  };
}

let statusRefreshActive = false;
async function refreshController() {
  if (statusRefreshActive) return;
  statusRefreshActive = true;
  try {
    const snapshot = await controllerSnapshot();
    state.connected = snapshot.connected;
    state.activeState = snapshot.activeState;
    state.currentWposZ = Number.isFinite(snapshot.wposZ) ? snapshot.wposZ : null;
    $('currentWpos').textContent = Number.isFinite(state.currentWposZ) ? state.currentWposZ.toFixed(3) : '—';
    $('readWpos').disabled = !state.connected || state.activeState !== 'Idle' || !Number.isFinite(state.currentWposZ) || state.reading;
  } catch {
    state.connected = false;
    state.currentWposZ = null;
    $('currentWpos').textContent = '—';
    $('readWpos').disabled = true;
  } finally {
    statusRefreshActive = false;
  }
}

function renderDepthControls() {
  const unit = unitInfo();
  $('units').textContent = unit.name;
  $('maxDepth').step = String(unit.step);
  $('maxDepth').disabled = !Number.isFinite(state.stockDepthMm);
  $('shallower').disabled = !Number.isFinite(state.stockDepthMm);
  $('deeper').disabled = !Number.isFinite(state.stockDepthMm);
  $('maxDepth').value = Number.isFinite(state.maxDepthMm)
    ? (state.maxDepthMm / unit.scale).toFixed(unit.name === 'in' ? 3 : 2)
    : '';
  updateApplyButton();
}

function refreshProgramAnalysis() {
  if (!state.sourceText) {
    state.analysis = null;
    renderDepthControls();
    return;
  }
  try {
    state.analysis = analyzeDepth(state.sourceText, 'negative');
    renderDepthControls();
    showStatus('');
  } catch (error) {
    state.analysis = null;
    renderDepthControls();
    showStatus('Unsupported NC file.', 'error');
  }
}

async function readWpos() {
  if (state.reading) return;
  state.reading = true;
  $('readWpos').disabled = true;
  try {
    const first = await controllerSnapshot();
    if (!first.connected) throw new Error('Connect to the controller.');
    if (first.activeState !== 'Idle') throw new Error('Wait for Idle.');
    if (!Number.isFinite(first.wposZ)) throw new Error('WPOS Z unavailable.');
    await delay(300);
    const second = await controllerSnapshot();
    if (!second.connected || second.activeState !== 'Idle') throw new Error('Controller state changed.');
    if (!Number.isFinite(second.wposZ)) throw new Error('WPOS Z unavailable.');
    if (Math.abs(second.wposZ - first.wposZ) > 0.02) throw new Error('WPOS Z is moving.');
    state.currentWposZ = second.wposZ;
    state.stockDepthMm = Math.abs(second.wposZ);
    state.maxDepthMm = state.stockDepthMm;
    $('currentWpos').textContent = second.wposZ.toFixed(3);
    renderDepthControls();
    showStatus('WPOS read.');
  } catch (error) {
    showStatus(error?.message || 'Could not read WPOS.', 'error');
  } finally {
    state.reading = false;
    await refreshController();
  }
}

$('file').addEventListener('change', async () => {
  const file = $('file').files?.[0];
  if (!file) return;
  try {
    state.sourceText = await file.text();
    state.sourceName = file.name;
    $('fileName').textContent = state.sourceName;
    refreshProgramAnalysis();
  } catch (error) {
    state.sourceText = ''; state.sourceName = ''; state.analysis = null;
    $('fileName').textContent = '';
    renderDepthControls();
    showStatus(error?.message || 'Could not read NC file.', 'error');
  }
});

$('readWpos').addEventListener('click', readWpos);
$('maxDepth').addEventListener('input', () => {
  const value = $('maxDepth').value.trim();
  const numeric = Number(value);
  state.maxDepthMm = value && Number.isFinite(numeric) && numeric >= 0 ? numeric * unitInfo().scale : null;
  updateApplyButton();
});
$('shallower').addEventListener('click', () => {
  const { step, scale } = unitInfo();
  state.maxDepthMm = Math.max(0, (state.maxDepthMm ?? state.stockDepthMm ?? 0) - step * scale);
  renderDepthControls();
});
$('deeper').addEventListener('click', () => {
  const { step, scale } = unitInfo();
  state.maxDepthMm = (state.maxDepthMm ?? state.stockDepthMm ?? 0) + step * scale;
  renderDepthControls();
});

$('apply').addEventListener('click', async () => {
  if (!state.sourceText || !state.analysis || !Number.isFinite(state.maxDepthMm)) return;
  const unit = unitInfo();
  $('apply').disabled = true;
  try {
    const result = limitDepth(state.sourceText, state.maxDepthMm, 'negative', activeUnits());
    const requested = state.maxDepthMm / unit.scale;
    const stem = state.sourceName.replace(/\.[^.]+$/, '');
    const outputName = `${stem}-max-depth-${requested.toFixed(unit.name === 'in' ? 3 : 2)}${unit.name}.nc`;
    await gcode.loadToVisualizer(result.text, outputName);
    showStatus('Applied to visualizer.', 'success');
  } catch (error) {
    showStatus(error?.message || 'Could not apply max depth.', 'error');
  } finally {
    renderDepthControls();
  }
});

void refreshController();
window.setInterval(refreshController, 500);
