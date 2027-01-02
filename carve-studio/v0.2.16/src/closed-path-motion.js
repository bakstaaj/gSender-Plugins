// Emit a safe approach for each closed pass. Only descend in place when the
// preceding cut ended at precisely the same XY; never rapid across stock.
export function createClosedPathMotion(lines,{safeZ,plunge,feed}) {
  let last=null;
  const same=(a,b)=>a&&Math.hypot(a.x-b.x,a.y-b.y)<1e-8;
  const fmt=n=>n.toFixed(3);
  return {
    cut(points,depth) {
      if(points.length<2||!same(points[0],points.at(-1)))throw Error('A closed pass must return to its starting point.');
      const start=points[0],z=p=>p.cutDepth??depth;
      if(!same(last,start)){
        lines.push('G0 Z'+fmt(safeZ),'G0 X'+fmt(start.x)+' Y'+fmt(start.y));
      }
      lines.push('G1 Z-'+fmt(z(start))+' F'+plunge.toFixed(1));
      for(const p of points.slice(1)){
        lines.push('G1 X'+fmt(p.x)+' Y'+fmt(p.y)+(p.cutDepth==null?'':' Z-'+fmt(z(p)))+' F'+feed.toFixed(1));
      }
      last={x:points.at(-1).x,y:points.at(-1).y};
    },
    // An open path cannot be stepped down at its far end without first
    // returning through the cut at the previous depth.
    retract(){if(last){lines.push('G0 Z'+fmt(safeZ));last=null;}}
  };
}
