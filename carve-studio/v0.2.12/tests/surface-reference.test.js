import test from 'node:test';
import assert from 'node:assert/strict';
import {surfaceDepth,surfaceFirst,surfaceReferencedJobs,referenceJobToSurface} from '../src/surface-reference.js';

const surface={id:2,operation:'surfacing',surfaceDepth:1.5,gcode:'G0 Z5\nG1 Z-1.5'};
const pocket={id:1,name:'Pocket',operation:'pocket',gcode:'(Depth Z-3)\nG21 G90\nG0 Z5\nG0 Z0\nG1 Z-1\nG2 X2 Y3 I1 J0 Z-2\nG0 Z5'};
test('surface runs first and subsequent cuts reference the lowered surface',()=>{
  assert.deepEqual(surfaceFirst([pocket,surface]).map(j=>j.id),[2,1]);
  const result=surfaceReferencedJobs([pocket,surface],10);
  assert.equal(result[0].gcode,surface.gcode);
  assert.match(result[1].gcode,/\(Depth Z-3\)/);
  assert.match(result[1].gcode,/G0 Z5\nG0 Z-1.500\nG1 Z-2.500/);
  assert.match(result[1].gcode,/I1 J0 Z-3.500/);
  assert.match(pocket.gcode,/G1 Z-1\n/);
});
test('older surface depth is recovered and ambiguous setups are rejected',()=>{
  assert.equal(surfaceDepth([{...surface,surfaceDepth:undefined}]),1.5);
  assert.throws(()=>surfaceDepth([surface,surface]),/one surfacing/);
  assert.throws(()=>surfaceReferencedJobs([surface],1),/positive stock/);
});
test('through profiles keep bottom and tab height at original stock elevations',()=>{
  const job={name:'Profile',operation:'profile',throughStock:true,tabHeight:2,gcode:'G90\nG0 Z5\nG1 Z-4\nG1 Z-8\nG1 Z-10'};
  const code=referenceJobToSurface(job,1.5,10).gcode;
  assert.match(code,/G1 Z-4.750/);
  assert.match(code,/G1 Z-8.000\nG1 Z-10.000/);
});
test('rejects excessive depth and incremental programs',()=>{
  assert.throws(()=>referenceJobToSurface({...pocket,gcode:'G1 Z-9'},1.5,10),/remaining stock/);
  assert.throws(()=>referenceJobToSurface({...pocket,gcode:'G91\nG1 Z-1'},1.5,10),/relative Z/);
});
