import {clipVectorRegionToStock, offsetVectorRegion} from './closed-vector-geometry.js';

const EPS = 1e-7;
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
const close = points => distance(points[0],points.at(-1))>EPS ? [...points,{...points[0]}] : points;

function scanIntervals(rings,y) {
  const hits = [];
  for (const ring of rings) {
    for (let i=0;i<ring.length;i++) {
      const a=ring[i], b=ring[(i+1)%ring.length];
      if ((a.y<=y && b.y>y) || (b.y<=y && a.y>y))
        hits.push(a.x+(y-a.y)*(b.x-a.x)/(b.y-a.y));
    }
  }
  hits.sort((a,b)=>a-b);
  const segments=[];
  for(let i=0;i+1<hits.length;i+=2)
    if(hits[i+1]-hits[i]>EPS)segments.push([{x:hits[i],y},{x:hits[i+1],y}]);
  return segments;
}

export function buildSurfacingToolpath({stock,rings=null,diameter,crossover,depth,stepdown,safeZ,feed,plunge,rpm}) {
  if (![stock.width,stock.height,stock.thickness,diameter,depth,stepdown,safeZ,feed,plunge,rpm].every(v=>Number.isFinite(v)&&v>0)
    || !Number.isFinite(crossover) || crossover<0 || crossover>=95 || depth>stock.thickness+EPS)
    throw Error('Enter valid surfacing values. Depth must fit the stock and crossover must be from 0 to less than 95%.');
  const stepover=diameter*(1-crossover/100);
  const paths=[];
  if (!rings) {
    const rows=Math.max(1,Math.ceil(stock.height/stepover));
    if(rows>10000)throw Error('Too many surfacing rows. Increase the cutter diameter or reduce crossover.');
    const zigzag=[];
    for(let i=0;i<=rows;i++){
      const y=stock.height*i/rows;
      zigzag.push(...(i%2?[{x:stock.width,y},{x:0,y}]:[{x:0,y},{x:stock.width,y}]));
    }
    paths.push(zigzag);
  } else {
    const components=clipVectorRegionToStock(rings,stock.width,stock.height);
    const inset=components.flatMap(component=>offsetVectorRegion(component.map(ring=>ring.map(([x,y])=>({x,y}))),-diameter/2));
    if(!inset.length)throw Error('The surfacing tool does not fit inside the selected area. Choose a smaller tool.');
    let row=0;
    for(const component of inset) {
      const boundaries=component.map(ring=>ring.map(([x,y])=>({x,y})));
      const ys=boundaries.flat().map(p=>p.y), min=Math.min(...ys), max=Math.max(...ys);
      const rows=Math.max(1,Math.ceil((max-min)/stepover));
      if(rows>10000)throw Error('Too many surfacing rows. Increase the cutter diameter or reduce crossover.');
      for(let i=0;i<=rows;i++){
        const y=min+EPS+(max-min-2*EPS)*i/rows;
        const segments=scanIntervals(boundaries,y);
        if(row++%2)segments.reverse().forEach(segment=>segment.reverse());
        paths.push(...segments);
      }
      // Trace the inset boundary to finish the edges of the selected area.
      paths.push(...boundaries.filter(ring=>ring.length>=3).map(close));
    }
  }
  const passes=Math.ceil(depth/stepdown);
  if(passes>1000 || paths.reduce((n,p)=>n+p.length,0)*passes>1000000)
    throw Error('This surfacing job is too large. Increase pass depth or crossover spacing.');
  const fmt=n=>n.toFixed(3), lines=['(Carve Studio surfacing)',
    '(Crossover '+crossover+' percent; stepover '+fmt(stepover)+' mm.)',
    '(Verify cutter overhang, stock zero and workholding before cutting.)',
    'G21 G90 G17 G94','G0 Z'+fmt(safeZ),'M3 S'+Math.round(rpm)];
  for(let pass=1;pass<=passes;pass++){
    const z=Math.min(depth,pass*stepdown);
    for(const path of paths){
      const first=path[0];
      lines.push('G0 Z'+fmt(safeZ),'G0 X'+fmt(first.x)+' Y'+fmt(first.y),'G1 Z-'+fmt(z)+' F'+plunge);
      for(const p of path.slice(1))lines.push('G1 X'+fmt(p.x)+' Y'+fmt(p.y)+' F'+feed);
    }
  }
  lines.push('G0 Z'+fmt(safeZ),'M5','M30');
  return {gcode:lines.join('\n')+'\n',paths,passes,stepover};
}
