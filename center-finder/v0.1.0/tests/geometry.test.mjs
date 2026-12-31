import test from 'node:test';
import assert from 'node:assert/strict';
import {circleCenter, rectangleCenter, regularPolygonCenter} from '../src/geometry.mjs';
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);
test('circle recovers center from four cardinal probe positions',()=>{
 const r=circleCenter([{x:110,y:200},{x:100,y:210},{x:90,y:200},{x:100,y:190}]); near(r.x,100);near(r.y,200);near(r.radius,10);
});
test('rectangle uses opposite faces and averages extra contacts',()=>{
 const r=rectangleCenter([{x:-4,y:1,side:'west'},{x:6,y:0,side:'east'},{x:0,y:-3,side:'south'},{x:0,y:9,side:'north'},{x:6,y:2,side:'east'}]);near(r.x,1);near(r.y,3);
});
test('regular pentagon center uses oriented face normals',()=>{
 const points=Array.from({length:5},(_,i)=>{let a=i*2*Math.PI/5,nx=Math.cos(a),ny=Math.sin(a);return {x:3+12*nx,y:-2+12*ny,nx,ny};});
 const r=regularPolygonCenter(points);near(r.x,3);near(r.y,-2);near(r.offset,12);
});
test('regular triangle permits one contact per face',()=>{
 const points=Array.from({length:3},(_,i)=>{let a=i*2*Math.PI/3,nx=Math.cos(a),ny=Math.sin(a);return {x:2+8*nx,y:4+8*ny,nx,ny};});
 const r=regularPolygonCenter(points);near(r.x,2);near(r.y,4);near(r.offset,8);
});
test('rejects degenerate or missing contacts',()=>{
 assert.throws(()=>circleCenter([{x:0,y:0},{x:1,y:0},{x:2,y:0},{x:3,y:0}]));
 assert.throws(()=>rectangleCenter(Array(4).fill({x:0,y:0,side:'north'})));
});
