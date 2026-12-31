import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source=await readFile(new URL('../src/main.js',import.meta.url),'utf8');
const start=source.indexOf('function updateCenterFields(');
const end=source.indexOf('\nasync function runCenterFinder(', start);
assert.ok(start>=0 && end>start);
function setup() {
  const fields={centerShape:{value:'circle'},centerMode:{value:'outside'},centerWidth:{value:'50'},centerHeight:{value:'50'},centerSides:{value:'6'},centerSamples:{value:'4'},centerAngle:{value:'0'},centerSidesField:{},centerAngleField:{}};
  const ctx={$:id=>fields[id],positive:n=>Number.isFinite(n)&&n>0,Number,Math,Error};
  vm.createContext(ctx);vm.runInContext(source.slice(start,end),ctx);
  return {fields,ctx};
}
test('polygon fields and probe minimum follow shape and side count',()=>{
 const {fields,ctx}=setup();ctx.updateCenterFields(false);
 assert.equal(fields.centerSidesField.hidden,true);assert.equal(fields.centerAngleField.hidden,true);assert.equal(fields.centerSamples.value,'4');
 fields.centerShape.value='polygon';ctx.updateCenterFields(true);
 assert.equal(fields.centerSidesField.hidden,false);assert.equal(fields.centerAngleField.hidden,false);assert.equal(fields.centerSamples.value,'6');assert.equal(fields.centerSamples.min,'6');
 fields.centerSamples.value='9';fields.centerSides.value='8';ctx.updateCenterFields(false);assert.equal(fields.centerSamples.value,'9');
 fields.centerSides.value='10';ctx.updateCenterFields(false);assert.equal(fields.centerSamples.value,'10');
 fields.centerShape.value='circle';ctx.updateCenterFields(true);assert.equal(fields.centerSamples.value,'4');assert.equal(fields.centerSidesField.hidden,true);
});
test('validation permits any whole count at or above the shape minimum',()=>{
 const {fields,ctx}=setup();fields.centerSamples.value='5';assert.equal(ctx.readCenterSetup().count,5);
 fields.centerShape.value='polygon';fields.centerSides.value='3';fields.centerSamples.value='3';assert.equal(ctx.readCenterSetup().count,3);
 fields.centerSamples.value='2';assert.throws(()=>ctx.readCenterSetup(),/whole number/);
 fields.centerSamples.value='7';assert.equal(ctx.readCenterSetup().count,7);
});
