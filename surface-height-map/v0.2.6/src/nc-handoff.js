const DB_NAME = 'gsender-plugin-nc-handoff';
const STORE_NAME = 'handoffs';
const HANDOFF_KEY = 'carve-studio-to-surface-height-map';
const MARKER_KEY = `gsender.nc-handoff.${HANDOFF_KEY}`;
const CHANNEL_NAME = 'gsender-plugin-nc-handoff';
function openHandoffDb() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(new Error('IndexedDB is unavailable in this plugin view.'));
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME, { keyPath: 'id' }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open the NC handoff store.'));
  });
}
async function storeRecord(record) {
  const db = await openHandoffDb();
  try { await new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).put(record);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('Could not save the NC handoff.'));
    transaction.onabort = () => reject(transaction.error || new Error('NC handoff was canceled.'));
  }); } finally { db.close(); }
}
async function readRecord(id) {
  const db = await openHandoffDb();
  try { return await new Promise((resolve, reject) => {
    const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(id);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('Could not read the NC handoff.'));
  }); } finally { db.close(); }
}
async function removeRecord(id) {
  const db = await openHandoffDb();
  try { await new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).delete(id);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('Could not clear the NC handoff.'));
  }); } finally { db.close(); }
}
function writeMarker(record) { localStorage.setItem(MARKER_KEY, JSON.stringify({ id: record.id, createdAt: record.createdAt })); }
export async function sendNcToSurfaceHeightMap(gcode, fileName) {
  if (typeof gcode !== 'string' || !gcode.trim()) throw new Error('Build an NC file before sending it to Surface Height Map.');
  const record = { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, createdAt: Date.now(), fileName, gcode };
  await storeRecord(record);
  try { writeMarker(record); } catch { /* The live channel still works if persistent browser storage is blocked. */ }
  try { const channel = new BroadcastChannel(CHANNEL_NAME); channel.postMessage({ type: 'nc-ready', id: record.id, fallback: record }); channel.close(); } catch { /* Surface Height Map can retrieve the stored record when opened. */ }
  return record;
}
export function subscribeToNcHandoff(onRecord) {
  const seen = new Set();
  const deliver = async (id, fallback) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    try { const record = await readRecord(id).catch(() => null) || fallback; if (record?.gcode) onRecord(record); else seen.delete(id); } catch { seen.delete(id); }
  };
  try { const channel = new BroadcastChannel(CHANNEL_NAME); channel.addEventListener('message', (event) => { if (event.data?.type === 'nc-ready') void deliver(event.data.id, event.data.fallback); }); } catch { /* Persistent handoff remains available when BroadcastChannel is unavailable. */ }
  const checkPending = async () => {
    let marker;
    try { marker = JSON.parse(localStorage.getItem(MARKER_KEY) || 'null'); } catch { return; }
    if (!marker?.id) return;
    if (Date.now() - Number(marker.createdAt || 0) > 7 * 24 * 60 * 60 * 1000) { try { localStorage.removeItem(MARKER_KEY); } catch { /* ignore inaccessible storage */ } return; }
    await deliver(marker.id);
  };
  void checkPending();
  window.addEventListener('storage', (event) => { if (event.key === MARKER_KEY) void checkPending(); });
  return async (id) => {
    if (!id) return;
    try { await removeRecord(id); } catch { /* The file is already imported into this plugin. */ }
    try { const marker = JSON.parse(localStorage.getItem(MARKER_KEY) || 'null'); if (marker?.id === id) localStorage.removeItem(MARKER_KEY); } catch { /* ignore inaccessible storage */ }
  };
}
