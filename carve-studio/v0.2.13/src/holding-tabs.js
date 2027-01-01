const EPS=1e-8;
const SIN_ANGLE=Math.sin(Math.PI/1800);
const LINE_TOL=.002;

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
      const before=turn(segments[(run.first+segments.length-1)%segments.length],run);
      const after=turn(run,segments[(run.last+1)%segments.length]);
      const maxTurn=Math.sin(Math.PI/6);
      if(before*after>0&&Math.abs(before)<=maxTurn&&Math.abs(after)<=maxTurn&&
        Math.min(Math.abs(before),Math.abs(after))>=.5*Math.max(Math.abs(before),Math.abs(after)))return false;
    }
    return true;
  }).map(run=>({...run,n:0,capacity:1+Math.floor((run.length-2*clearance+EPS)/spacing)}));
  for(let i=0;i<count;i++){
    const next=eligible.filter(run=>run.n<run.capacity).sort((a,b)=>a.n-b.n||b.length/(b.n+1)-a.length/(a.n+1))[0];
    if(!next)break;
    next.n++;
  }
  const centers=[];
  for(const run of eligible)for(let i=0;i<run.n;i++){
    const evenlySpaced=run.length/(2*run.n)>=clearance&&run.length/run.n>=spacing;
    const along=run.n===1?run.length/2:evenlySpaced?(i+.5)*run.length/run.n:clearance+(run.length-2*clearance)*i/(run.n-1);
    centers.push((run.start+along)%perimeter);
  }
  return centers.sort((a,b)=>a-b);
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
