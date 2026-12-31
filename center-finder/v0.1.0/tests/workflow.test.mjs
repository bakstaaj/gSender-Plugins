import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {circleCenter, rectangleCenter, regularPolygonCenter} from '../src/geometry.mjs';
import {boundedTravelHeight} from '../src/heights.mjs';

const source=await readFile(new URL('../src/main.js',import.meta.url),'utf8');
const start=source.indexOf('async function runCenterFinder(');
const end=source.indexOf('\ninitialize();',start);
assert.ok(start>=0 && end>start);

async function simulate(mode,{earlyContact=false,insideRadius=24,travel=100,zMax=100}={}) {
  const position=[0,0,2], state={wposZeroMachine:[0,0,0],bedStartMpos:[0,0,20],stopScan:false,probePinKnown:true,probePinActive:false};
  const center=mode==='outside'?[0,30]:[0,0], radius=mode==='outside'?26:insideRadius;
  const steps=[], display={textContent:''}; let contacted=false, zeroCommand='', workOffset=[0,0,0];
  const context={state,Math,Number,Error,Z_LIMIT_MARGIN:0.5,boundedTravelHeight,parseOptionalProbe:r=>r.report,
    circleCenter,rectangleCenter,regularPolygonCenter,$:()=>display,setOriginMessage:()=>{},
    checkScanTravel:()=>{}, requestFreshControllerStatus:async()=>({wpos:position.map((v,i)=>v-workOffset[i]),mpos:[...position],state:'Idle'}),
    scanMove:async p=>{steps.push(['move',...p]);position.splice(0,3,...p);return {wpos:[...p],mpos:[...p]};},
    moveXYWithProbeGuard:async ({targetWpos})=>{steps.push(['xy',...targetWpos]);position[0]=targetWpos[0];position[1]=targetWpos[1];},
    queryProbeController:async cmd=>{
      const z=Number(cmd.match(/ Z([-\d.]+)/)[1]);
      if(earlyContact&&!contacted){contacted=true;position[2]=5;steps.push(['down-contact',5]);return {complete:true,ok:true,report:{triggered:true,mpos:[...position]}};}
      position[2]=z;steps.push(['down',z]);return {complete:true,ok:true,report:{triggered:false,mpos:[...position]}};
    },
    waitForIdle:async()=>({wpos:[...position],mpos:[...position]}),
    probeTravelLine:async (from,target)=>{
      steps.push(['probe-target',...target]);
      const dx=target[0]-from[0],dy=target[1]-from[1],length=Math.hypot(dx,dy),ux=dx/length,uy=dy/length;
      const x=from[0]-center[0],y=from[1]-center[1],b=2*(x*ux+y*uy),c=x*x+y*y-radius*radius,disc=b*b-4*c;
      assert.ok(disc>=0,'path intersects circle');
      const t=[(-b-Math.sqrt(disc))/2,(-b+Math.sqrt(disc))/2].filter(v=>v>=0&&v<=length).sort((a,b)=>a-b)[0];
      assert.ok(Number.isFinite(t),'circle contact lies within probe move');
      position[0]+=ux*t;position[1]+=uy*t;steps.push(['side',...position]);
      return {contact:[...position],direction:[ux,uy]};
    },
    waitForProbeClearAfterRetract:async (_l,p)=>{position[0]=p[0];position[1]=p[1];steps.push(['release',...position]);},
    queryController:async cmd=>{zeroCommand=cmd;steps.push(['zero',...position]);workOffset=[position[0],position[1],workOffset[2]];return {complete:true,ok:true};}
  };
  vm.createContext(context);
  vm.runInContext(source.slice(start,end),context);
  const limits={x:{min:-travel,max:travel},y:{min:-travel,max:travel},z:{min:-100,max:zMax}};
  await context.runCenterFinder({diameter:2,radius:1,slowFeed:20},limits,{mode,shape:'circle',width:50,height:50,count:4});
  return {state,position,steps,zeroCommand};
}
test('outside scan probes four sides, returns to starting Z and sets center',async()=>{
 const r=await simulate('outside');assert.ok(Math.abs(r.state.wposZeroMachine[1]-30)<1e-6);assert.equal(r.position[2],20);assert.equal(r.steps.filter(s=>s[0]==='side').length,4);assert.match(r.zeroCommand,/G10 L20 P1 X0 Y0$/);assert.deepEqual(r.steps.slice(-3).map(s=>s[0]),['move','xy','zero']);assert.ok(Math.abs(r.position[0])<1e-6&&Math.abs(r.position[1]-30)<1e-6);assert.equal(r.state.wposZeroMachine[2],0);
});
test('inside scan returns to starting XY at 1D between contacts, then raises for center',async()=>{
 const r=await simulate('inside');
 const contacts=r.steps.map((s,i)=>s[0]==='side'?i:-1).filter(i=>i>=0);
 assert.equal(contacts.length,4);
 for(let i=0;i<contacts.length;i++){
  const until=contacts[i+1]??r.steps.length;
  const between=r.steps.slice(contacts[i]+1,until);
  assert.deepEqual(between[0].slice(0,1),['release']);
  assert.deepEqual(between[1],['xy',0,0]);
  if(i<3)assert.ok(!between.some(s=>s[0]==='move'||s[0]==='down'||s[0]==='down-contact'));
 }
 assert.equal(r.steps.filter(s=>s[0]==='move').length,1);
 assert.equal(r.position[2],20);
});
test('outside scan retracts 1D above a new downward contact',async()=>{
 const r=await simulate('outside',{earlyContact:true});
 assert.ok(r.steps.some(s=>s[0]==='move'&&s[3]===7));
});
test('inside probe endpoints stay within the travel margin and still find the opening',async()=>{
 const r=await simulate('inside',{insideRadius:9,travel:15});
 const targets=r.steps.filter(s=>s[0]==='probe-target');
 assert.equal(targets.length,4);
 for(const p of targets)assert.ok(Math.abs(p[1])<=14.5&&Math.abs(p[2])<=14.5);
 assert.ok(Math.abs(r.position[0])<1e-6&&Math.abs(r.position[1])<1e-6);
 assert.match(r.zeroCommand,/G10 L20 P1 X0 Y0$/);
});
test('a start at the Z limit uses a slightly lower travel height through the final center move',async()=>{
 const r=await simulate('inside',{zMax:20});
 assert.equal(r.position[2],19.49);
 assert.deepEqual(r.steps.slice(-3).map(s=>s[0]),['move','xy','zero']);
 assert.equal(r.steps.at(-3)[3],19.49);
});
