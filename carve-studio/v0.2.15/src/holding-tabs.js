const EPS=1e-8;
const SIN_ANGLE=Math.sin(Math.PI/1800);
const LINE_TOL=.002;

// Find the largest minimum circular distance between tab centers, constrained
// to straight-section intervals. A feasible arrangement can be rotated until
// one center reaches an interval boundary, so test those anchors in each search.
function spreadCenters(runs,count,perimeter,clearance,spacing){
  if(count===1){const longest=[...runs].sort((a,b)=>b.length-a.length)[0];return longest?[(longest.start+longest.length/2)%perimeter]:[];}
  const intervals=[];
  for(const run of runs){
    const start=((run.start+clearance)%perimeter+perimeter)%perimeter;
    const end=start+Math.max(0,run.length-2*clearance);
    if(end>perimeter){intervals.push([start,perimeter],[0,end-perimeter]);}
    else intervals.push([start,end]);
  }
  if(!intervals.length)return [];
  intervals.sort((a,b)=>a[0]-b[0]);
  const merged=[];
  for(const [a,b] of intervals){const last=merged.at(-1);if(last&&a<=last[1]+EPS)last[1]=Math.max(last[1],b);else merged.push([a,b]);}
  const extended=[...merged,...merged.map(([a,b])=>[a+perimeter,b+perimeter])];
  const nextAt=target=>{
    let lo=0,hi=extended.length;
    while(lo<hi){const mid=(lo+hi)>>1;if(extended[mid][1]<target-EPS)lo=mid+1;else hi=mid;}
    return lo<extended.length?Math.max(target,extended[lo][0]):Infinity;
  };
  const midpoints=runs.map(run=>((run.start+run.length/2)%perimeter+perimeter)%perimeter);
  const anchors=[...midpoints,...merged.flatMap(([a,b])=>[a,b])];
  const solve=(gap,prefer=false)=>{
    let best=null,bestError=Infinity,bestCenterError=Infinity;
    for(const anchor of anchors){
      const centers=[anchor];
      while(centers.length<count){const next=nextAt(centers.at(-1)+gap);if(!Number.isFinite(next)||next>anchor+perimeter-gap+EPS)break;centers.push(next);}
      if(centers.length!==count)continue;
      if(!prefer)return centers;
      const ideal=perimeter/count;
      const error=centers.reduce((sum,c,i)=>sum+(centers[(i+1)%count]+(i===count-1?perimeter:0)-c-ideal)**2,0);
      const centerError=centers.reduce((sum,c)=>sum+Math.min(...midpoints.map(m=>{
        const d=Math.abs(((c%perimeter)+perimeter)%perimeter-m);return Math.min(d,perimeter-d)**2;
      })),0);
      if(error<bestError-1e-6||(Math.abs(error-bestError)<=1e-6&&centerError<bestCenterError)){
        bestError=error;bestCenterError=centerError;best=centers;
      }
    }
    return best;
  };
  let best=solve(spacing);
  if(!best)return [];
  const ideal=perimeter/count;
  if(solve(ideal))return solve(ideal,true).map(c=>((c%perimeter)+perimeter)%perimeter).sort((a,b)=>a-b);
  let lo=spacing,hi=perimeter/count;
  for(let i=0;i<32;i++){const mid=(lo+hi)/2,found=solve(mid);if(found){lo=mid;best=found;}else hi=mid;}
  best=solve(Math.max(spacing,lo-1e-7),true)||best;
  return best.map(c=>((c%perimeter)+perimeter)%perimeter).sort((a,b)=>a-b);
}

// Work in tool-centerline distance, including the closing segment. Consecutive
// collinear pieces form a straight run. Sampled curves must stay in the line
// tolerance for the entire run.
export function planHoldingTabs(points,{count,width}) {
  if(!Number.isInteger(count)||count<1||!(width>0)||points.length<3)return [];
  const lengths=[0],segments=[];
  for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i],length=Math.hypot(b.x-a.x,b.y-a.y);
    if(length>EPS)segments.push({a,b,start:lengths.at(-1),length,ux:(b.x-a.x)/length,uy:(b.y-a.y)/length});
    lengths.push(lengths.at(-1)+length);
  }
  const perimeter=lengths.at(-1);
  if(segments.length<3||Math.hypot(points[0].x-points.at(-1).x,points[0].y-points.at(-1).y)>EPS)return [];
  const turn=(a,b)=>a.ux*b.uy-a.uy*b.ux;
  const aligned=(a,b)=>a.ux*b.ux+a.uy*b.uy>0&&Math.abs(turn(a,b))<=SIN_ANGLE;
  const follows=(run,seg)=>aligned(run,seg)&&Math.abs(run.ux*(seg.b.y-run.a.y)-run.uy*(seg.b.x-run.a.x))<=LINE_TOL;
  // Start at a direction break so a straight edge crossing the seam stays whole.
  let first=segments.findIndex((seg,i)=>!aligned(segments[(i+segments.length-1)%segments.length],seg));
  if(first<0)return [];
  const runs=[];
  for(let k=0;k<segments.length;k++){
    const index=(first+k)%segments.length,seg=segments[index],run=runs.at(-1);
    if(run&&follows(run,seg)){run.length+=seg.length;run.last=index;run.pieces++;}
    else runs.push({...seg,first:index,last:index,pieces:1});
  }
  const ramp=Math.min(2,width/3),margin=Math.max(.5,width/4);
  const clearance=width/2+ramp+margin,spacing=width+2*ramp+margin;
  const eligible=runs.filter(run=>{
    if(run.length+EPS<2*clearance)return false;
    // A single chord with similar turns on either side is commonly a sampled
    // arc. Reject it conservatively, even if it is long enough for a tab.
    if(run.pieces===1){
      const previous=segments[(run.first+segments.length-1)%segments.length];
      const following=segments[(run.last+1)%segments.length];
      const before=turn(previous,run);
      const after=turn(run,following);
      const maxTurn=Math.sin(Math.PI/6);
      // A long straight side can meet sampled rounded corners tangentially.
      // Similar turns at both ends alone do not make that side an arc chord.
      const clearlyStraight=run.length>2*Math.max(previous.length,following.length);
      if(!clearlyStraight&&before*after>0&&Math.abs(before)<=maxTurn&&Math.abs(after)<=maxTurn&&
        Math.min(Math.abs(before),Math.abs(after))>=.5*Math.max(Math.abs(before),Math.abs(after)))return false;
    }
    return true;
  });
  for(let n=count;n>=1;n--){
    const centers=spreadCenters(eligible,n,perimeter,clearance,spacing);
    if(centers.length)return centers;
  }
  return [];
}

export function applyHoldingTabs(points,baseDepths,{count,width,height,stockThickness}) {
  if(!count)return points.map((p,i)=>({...p,cutDepth:baseDepths[i]}));
  const centers=planHoldingTabs(points,{count,width});
  if(centers.length<count)throw Error(`Only ${centers.length} of ${count} holding tabs fit on straight sections. Reduce tab count or width, or turn tabs off.`);
  const lengths=[0];
  for(let i=1;i<points.length;i++)lengths.push(lengths.at(-1)+Math.hypot(points[i].x-points[i-1].x,points[i].y-points[i-1].y));
  const perimeter=lengths.at(-1),ramp=Math.min(2,width/3),half=width/2;
  const wrap=d=>((d%perimeter)+perimeter)%perimeter,stations=[...lengths];
  for(const center of centers)for(const d of [center-half-ramp,center-half,center+half,center+half+ramp])stations.push(wrap(d));
  const limit=Math.max(0,stockThickness-height);
  return [...new Set(stations)].sort((a,b)=>a-b).map(d=>{
    let i=1;while(i<lengths.length-1&&lengths[i]<d)i++;
    const span=lengths[i]-lengths[i-1],t=span?(d-lengths[i-1])/span:0,a=points[i-1],b=points[i];
    const base=baseDepths[i-1]+(baseDepths[i]-baseDepths[i-1])*t;
    let factor=0;
    for(const center of centers){const delta=Math.abs(d-center),dist=Math.min(delta,perimeter-delta);
      factor=Math.max(factor,dist<=half?1:dist<half+ramp?(half+ramp-dist)/ramp:0);}
    return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,cutDepth:base-Math.max(0,base-limit)*factor};
  });
}
