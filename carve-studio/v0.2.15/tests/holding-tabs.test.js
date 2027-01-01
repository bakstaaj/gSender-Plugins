import test from 'node:test';
import assert from 'node:assert/strict';
import {planHoldingTabs,applyHoldingTabs} from '../src/holding-tabs.js';
import {compensateProfile} from '../src/profile-compensation.js';

const rectangle=[{x:0,y:0},{x:40,y:0},{x:40,y:20},{x:0,y:20},{x:0,y:0}];
test('outside compensation retains straight sides between rounded corners',()=>{
  const points=[{x:0,y:0},{x:125,y:0},{x:125,y:30}];
  for(let i=1;i<=8;i++){const a=i*Math.PI/16;points.push({x:105+20*Math.cos(a),y:30+20*Math.sin(a)});}
  points.push({x:20,y:50});
  for(let i=1;i<=8;i++){const a=Math.PI/2+i*Math.PI/16;points.push({x:20+20*Math.cos(a),y:30+20*Math.sin(a)});}
  points.push({...points[0]});
  const [offset]=compensateProfile([{closed:true,points}],'outside',4);
  const centers=planHoldingTabs(offset.points,{count:4,width:4});
  assert.equal(centers.length,4);
  const path=applyHoldingTabs(offset.points,offset.points.map(()=>10),{count:4,width:4,height:1,stockThickness:10});
  for(const p of path.filter(p=>p.cutDepth<10-1e-6)){
    assert.ok(Math.abs(p.y+2)<.003||Math.abs(p.y-52)<.003||Math.abs(p.x+2)<.003||Math.abs(p.x-127)<.003);
  }
});
test('tabs maximize separation along the closed contour',()=>{
  const points=[{x:0,y:0},{x:60,y:0},{x:60,y:20},{x:0,y:20},{x:0,y:0}];
  const centers=planHoldingTabs(points,{count:4,width:4});
  assert.equal(centers.length,4);
  const gaps=centers.map((c,i)=>(centers[(i+1)%4]+(i===3?160:0))-c);
  assert.ok(gaps.every(g=>Math.abs(g-40)<1e-5),JSON.stringify(gaps));
});
test('tabs and ramps sit on straight sides away from corners',()=>{
  assert.deepEqual(planHoldingTabs(rectangle,{count:4,width:4}),[20,50,80,110]);
  const path=applyHoldingTabs(rectangle,rectangle.map(()=>10),{count:4,width:4,height:2,stockThickness:10});
  assert.ok(path.some(p=>p.cutDepth===8));
  for(const corner of rectangle)assert.equal(path.find(p=>p.x===corner.x&&p.y===corner.y)?.cutDepth,10);
});
test('a straight section crossing the contour seam remains eligible',()=>{
  const points=[{x:20,y:0},{x:40,y:0},{x:40,y:20},{x:0,y:20},{x:0,y:0},{x:20,y:0}];
  const centers=planHoldingTabs(points,{count:4,width:4});
  assert.equal(centers.length,4);
  const path=applyHoldingTabs(points,points.map(()=>10),{count:4,width:4,height:2,stockThickness:10});
  assert.equal(path[0].cutDepth,path.at(-1).cutDepth);
});
test('sampled circles and short edges cannot receive tabs',()=>{
  const circle=Array.from({length:73},(_,i)=>({x:20*Math.cos(i*Math.PI/36),y:20*Math.sin(i*Math.PI/36)}));
  assert.deepEqual(planHoldingTabs(circle,{count:2,width:2}),[]);
  assert.throws(()=>applyHoldingTabs(circle,circle.map(()=>10),{count:2,width:2,height:2,stockThickness:10}),/straight sections/);
  assert.throws(()=>applyHoldingTabs(rectangle,rectangle.map(()=>10),{count:100,width:4,height:2,stockThickness:10}),/straight sections/);
});
test('curved sections between straight sides do not receive tabs',()=>{
  const arc=Array.from({length:37},(_,i)=>({x:10+10*Math.cos(i*Math.PI/36),y:20+10*Math.sin(i*Math.PI/36)}));
  const points=[{x:0,y:0},{x:20,y:0},...arc,{x:0,y:0}];
  const centers=planHoldingTabs(points,{count:3,width:2});
  assert.equal(centers.length,3);
  assert.ok(centers.every(d=>d<40||d>72));
});
test('offset toolpaths keep tabs off rounded cutter-compensation corners',()=>{
  const [offset]=compensateProfile([{closed:true,points:rectangle}],'outside',6);
  const path=applyHoldingTabs(offset.points,offset.points.map(()=>10),{count:4,width:4,height:2,stockThickness:10});
  const raised=path.filter(p=>p.cutDepth<10-1e-6);
  assert.ok(raised.length);
  assert.ok(raised.every(p=>Math.abs(p.y+3)<.003||Math.abs(p.y-23)<.003||Math.abs(p.x+3)<.003||Math.abs(p.x-43)<.003));
});
