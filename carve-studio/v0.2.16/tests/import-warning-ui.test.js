import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PLANAR_Z_TOLERANCE} from '../src/dxf-import.js';

test('drawing import warning has its dialog, list and both actions in the page',()=>{
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const dialog=html.match(/<dialog id="drawing-import-warning"[\s\S]*?<\/dialog>/)?.[0];
  assert.ok(dialog);
  assert.match(dialog,/id="drawing-import-warning-details"/);
  assert.match(dialog,/value="cancel"/);
  assert.match(dialog,/value="import"/);
});
test('warning and DXF parser share the same planar tolerance',()=>{
  const source=readFileSync(new URL('../src/main.js',import.meta.url),'utf8');
  assert.equal(PLANAR_Z_TOLERANCE,.001);
  assert.match(source,/return max-min>PLANAR_Z_TOLERANCE/);
});
