import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {circleCenter, rectangleCenter, regularPolygonCenter} from '../src/geometry.mjs';

const source=await readFile(new URL('../src/main.js',import.meta.url),'utf8');
const start=source.indexOf('async function runCenterFinder(');
const end=source.indexOf('\ninitialize();',start);
assert.ok(start>=0 && end>start);

async function simulate(mode,{earlyContact=false}={}) {
  const position=[0,0,2], state={wposZeroMachine:[0,0,0],bedStartMpos:[0,0,20],stopScan:false,probePinKnown:true,probePinActive:false};
  const center=mode==='outside'?[0,30]:[0,0], radius=mode==='outside'?26:24;
  const steps=[], display={textContent:''}; let contacted=false, zeroCommand='';
  const context={state,Math,Number,Error,parseOptionalProbe:r=>r.report,
    circleCenter,rectangleCenter,regularPolygonCenter,$:()=>display,setOriginMessage:()=>{},
    checkScanTravel:()=>{}, requestFreshControllerStatus:async()=>({wpos:[...position],mpos:[...position],state:'Idle'}),
    scanMove:async p=>{steps.push(['move',...p]);position.splice(0,3,...p);return {wpos:[...p],mpos:[...p]};},
    moveXYWithProbeGuard:async ({targetWpos})=>{steps.push(['xy',...targetWpos]);position[0]=targetWpos[0];position[1]=targetWpos[1];},
    queryProbeController:async cmd=>{
      const z=Number(cmd.match(/ Z([-\d.]+)/)[1]);
      if(earlyContact&&!contacted){contacted=true;position[2]=5;steps.push(['down-contact',5]);return {complete:true,ok:true,report:{triggered:true,mpos:[...position]}};}
      position[2]=z;steps.push(['down',z]);return {complete:true,ok:true,report:{triggered:false,mpos:[...position]}};
    },
    waitForIdle:async()=>({wpos:[...position],mpos:[...position]}),
    probeTravelLine:async (from,target)=>{
      const dx=target[0]-from[0],dy=target[1]-from[1],length=Math.hypot(dx,dy),ux=dx/length,uy=dy/length;
      const x=from[0]-center[0],y=from[1]-center[1],b=2*(x*ux+y*uy),c=x*x+y*y-radius*radius,disc=b*b-4*c;
      assert.ok(disc>=0,'path intersects circle');
      const t=[(-b-Math.sqrt(disc))/2,(-b+Math.sqrt(disc))/2].filter(v=>v>=0&&v<=length).sort((a,b)=>a-b)[0];
      assert.ok(Number.isFinite(t),'circle contact lies within probe move');
      position[0]+=ux*t;position[1]+=uy*t;steps.push(['side',...position]);
      return {contact:[...position],direction:[ux,uy]};
    },
    waitForProbeClearAfterRetract:async (_l,p)=>{position[0]=p[0];position[1]=p[1];steps.push(['release',...position]);},
    queryController:async cmd=>{zeroCommand=cmd;return {complete:true,ok:true};}
  };
  vm.createContext(context);
  vm.runInContext(source.slice(start,end),context);
  await context.runCenterFinder({diameter:2,radius:1,slowFeed:20},{},{mode,shape:'circle',width:50,height:50,count:4});
  return {state,position,steps,zeroCommand};
}
test('outside scan probes four sides, returns to starting Z and sets center',async()=>{
 const r=await simulate('outside');assert.ok(Math.abs(r.state.wposZeroMachine[1]-30)<1e-6);assert.equal(r.position[2],20);assert.equal(r.steps.filter(s=>s[0]==='side').length,4);assert.match(r.zeroCommand,/G10 L20 P1/);
});
test('inside scan uses the opening center and 1D above a new descent contact',async()=>{
 const r=await simulate('inside',{earlyContact:true});assert.ok(Math.abs(r.state.wposZeroMachine[0])<1e-6);assert.equal(r.state.wposZeroMachine[2],5);assert.ok(r.steps.some(s=>s[0]==='move'&&s[3]===7));assert.equal(r.position[2],20);
});
