import ClipperLib from 'clipper-lib';

// Separate filled regions while retaining their holes. Each region is
// cleared through all depth levels before the next region is approached.
export function pocketRegions(normalized,{scale=1000,toolRadius,stepover}) {
  const clipper=new ClipperLib.Clipper(),tree=new ClipperLib.PolyTree();
  clipper.AddPaths(normalized,ClipperLib.PolyType.ptSubject,true);
  if(!clipper.Execute(ClipperLib.ClipType.ctUnion,tree,ClipperLib.PolyFillType.pftNonZero,ClipperLib.PolyFillType.pftNonZero))throw Error('Could not resolve pocket regions.');
  const regions=[];
  function visit(node){
    for(const child of node.Childs()){
      if(!child.IsHole()){
        const paths=[child.Contour(),...child.Childs().filter(c=>c.IsHole()).map(c=>c.Contour())];
        const offsetter=new ClipperLib.ClipperOffset(2,.25);
        offsetter.AddPaths(paths,ClipperLib.JoinType.jtRound,ClipperLib.EndType.etClosedPolygon);
        const levels=[];
        for(let i=0;i<500;i++){
          const result=new ClipperLib.Paths();
          offsetter.Execute(result,-(toolRadius+i*stepover)*scale);
          if(!result.length)break;
          const loops=result.map(path=>{
            const points=path.map(p=>({x:p.X/scale,y:p.Y/scale}));
            if(points.length>2)points.push({...points[0]});
            return {id:'pocket-'+i,closed:true,points};
          }).filter(c=>c.points.length>=4);
          if(!loops.length)break;
          levels.push(loops);
        }
        if(levels.length)regions.push(levels);
      }
      visit(child);
    }
  }
  visit(tree);
  if(regions.flat(2).length>5000)throw Error('Pocketing produced more than 5,000 clearing loops. Increase the tool diameter or stepover.');
  return regions;
}
