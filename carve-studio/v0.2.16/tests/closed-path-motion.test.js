import test from 'node:test';
import assert from 'node:assert/strict';
import {createClosedPathMotion} from '../src/closed-path-motion.js';
import {pocketRegions} from '../src/pocket-regions.js';

const square=(x,y,w)=>[{x,y},{x:x+w,y},{x:x+w,y:y+w},{x,y:y+w},{x,y}];
test('successive closed depths descend in place and retract before moving elsewhere',()=>{
  const lines=[],motion=createClosedPathMotion(lines,{safeZ:5,plunge:200,feed:800});
  motion.cut(square(0,0,20),1);
  const boundary=lines.length;
  motion.cut(square(0,0,20),2);
  assert.equal(lines[boundary],'G1 Z-2.000 F200.0');
  motion.cut(square(50,0,20),1);
  motion.retract();
  assert.equal(lines.filter(l=>l==='G0 Z5.000').length,3);
  assert.ok(lines.includes('G0 X50.000 Y0.000'));
});
test('tab heights are preserved through repeated closed passes',()=>{
  const lines=[],motion=createClosedPathMotion(lines,{safeZ:5,plunge:200,feed:800});
  const p=square(0,0,20).map((v,i)=>({...v,cutDepth:i===1?2:1}));
  motion.cut(p,2);
  assert.ok(lines.some(l=>l.includes('Z-2.000 F800.0')));
  assert.throws(()=>motion.cut(p.slice(0,-1),2),/closed pass/);
});
test('disconnected pockets are separate regions and holes remain in their region',()=>{
  const rect=(x,y,w,reverse=false)=>{
    const p=square(x,y,w).slice(0,-1).map(v=>({X:v.x*1000,Y:v.y*1000}));
    return reverse?p.reverse():p;
  };
  const regions=pocketRegions([rect(0,0,30),rect(8,8,5,true),rect(50,0,20)],{toolRadius:1,stepover:2});
  assert.equal(regions.length,2);
  assert.ok(regions.every(r=>r.length>1));
  assert.ok(regions.some(r=>r[0].length===2));
  for(const region of regions){
    const xs=region.flat().flatMap(c=>c.points.map(p=>p.x));
    assert.ok(Math.max(...xs)<31||Math.min(...xs)>49);
  }
});
