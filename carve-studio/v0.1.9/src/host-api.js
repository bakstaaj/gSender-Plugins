export const standaloneBuild = import.meta.env.VITE_STANDALONE === 'true';

import * as host from '@sienci/gsender-plugin-sdk';

export const { file, gcode, navigation, machine, redux, storage, subscribeSelector } = host;

export async function saveFile(request) {
  const {content, options} = request;
  if (!standaloneBuild) return file.openSaveDialog(request);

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
