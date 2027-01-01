export const standaloneBuild = import.meta.env.VITE_STANDALONE === 'true';

import * as host from '@sienci/gsender-plugin-sdk';

export const { file, gcode, navigation, machine, redux, storage, subscribeSelector } = host;

const pluginBridgeChannel = 'gsender:plugin-bridge';
const fileSaveTimeoutMs = 180000;

function saveThroughPluginBridge(request) {
  const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return new Promise((resolve, reject) => {
    const finish = (callback, value) => {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      callback(value);
    };
    const timer = setTimeout(() => {
      finish(reject, new Error('The gSender save dialog did not respond within 3 minutes. Keep gSender open and try again.'));
    }, fileSaveTimeoutMs);
    const onMessage = (event) => {
      if (event.source !== window.parent || event.data?.channel !== pluginBridgeChannel) return;
      const response = event.data.response;
      if (!response || response.id !== id) return;
      if (response.ok) finish(resolve, response.result);
      else finish(reject, new Error(response.error || 'gSender could not save the file.'));
    };

    window.addEventListener('message', onMessage);
    window.parent.postMessage({
      channel: pluginBridgeChannel,
      request: {id, type: 'file:save', payload: request}
    }, '*');
  });
}

export async function saveFile(request) {
  const {content, options} = request;
  if (!standaloneBuild) return saveThroughPluginBridge(request);

  const name = options?.defaultFileName || 'carve-studio-download.txt';
  const extension = name.split('.').pop()?.toLowerCase();
  const type = extension === 'json' || extension === 'carve' ? 'application/json'
    : ['nc', 'gcode', 'tap'].includes(extension) ? 'text/plain'
      : extension === 'svg' ? 'image/svg+xml' : 'text/plain';
  const url = URL.createObjectURL(new Blob([content], {type: `${type};charset=utf-8`}));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return {success: true};
}
