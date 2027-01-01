const EPS = 1e-6;

export function surfaceFirst(jobs) {
  return [...jobs.filter(j=>j.operation==='surfacing'),...jobs.filter(j=>j.operation!=='surfacing')];
}

// Older saved projects have no surfaceDepth metadata. Their generated surfacing
// programs contain absolute cutting Z values, so recover the deepest one.
export function surfaceDepth(jobs) {
  const surfaces=jobs.filter(j=>j.operation==='surfacing');
  if(surfaces.length>1)throw Error('Keep one surfacing toolpath per setup so the new surface height is unambiguous.');
  if(!surfaces.length)return 0;
  const job=surfaces[0], saved=Number(job.surfaceDepth);
  if(Number.isFinite(saved)&&saved>0)return saved;
  let depth=0;
  for(const line of String(job.gcode||'').split(/\r?\n/)) {
    const code=line.replace(/\([^)]*\)/g,'').split(';')[0];
    for(const match of code.matchAll(/Z\s*([-+]?(?:\d+\.?\d*|\.\d+))/gi))depth=Math.max(depth,-Number(match[1]));
  }
  if(!depth)throw Error('The surfacing depth could not be determined. Regenerate the surfacing toolpath.');
  return depth;
}

// Generated programs use absolute metric Z. Keep positive clearance moves in
// the original stock coordinate system so travel stays above uncut material.
export function referenceJobToSurface(job, offset, thickness) {
  if(!offset||job.operation==='surfacing')return job;
  if(!(offset>0&&offset<thickness))throw Error('Surfacing must leave positive stock thickness.');
  const through=job.throughStock===true || (job.operation==='profile'&&/through stock thickness/i.test(job.gcode));
  if(job.operation.startsWith('edge-forming')&&job.throughStock===undefined)
    throw Error(`${job.name}: regenerate this older edge-forming toolpath to apply the new surface reference.`);
  const legacyTab=String(job.gcode).match(/holding tabs[^\n]*?([\d.]+)\s*mm high/i);
  const tabHeight=through?Math.max(0,Number(job.tabHeight??legacyTab?.[1])||0):0;
  const anchor=through?Math.max(0,Number(job.surfaceShapeDepth)||0):0;
  const limit=thickness-tabHeight;
  if(through&&offset+anchor>=limit-EPS)
    throw Error(`${job.name}: surfacing leaves too little material for the profile and tabs.`);
  let motion=0, absolute=true;
  const gcode=String(job.gcode).split(/\r?\n/).map(line=>{
    // Protect comments, including the Z words they may contain.
    const parts=line.split(/(\([^)]*\)|;.*$)/g);
    const code=parts.filter((_,i)=>i%2===0).join(' ');
    for(const m of code.matchAll(/(?:^|\s)G(90|91|0?[0123])(?=\s|[A-Z]|$)/gi)){
      const g=Number(m[1]);if(g===90||g===91)absolute=g===90;else motion=g;
    }
    if(!absolute)throw Error(`${job.name}: relative Z moves cannot be surface-adjusted.`);
    return parts.map((part,i)=>i%2?part:part.replace(/Z\s*([-+]?(?:\d+\.?\d*|\.\d+))/gi,(word,value)=>{
      const z=Number(value);
      if(z>EPS)return word;
      let depth=-z;
      if(through){
        if(depth<=anchor)depth=offset+depth;
        else if(depth<limit)depth=offset+anchor+(depth-anchor)*(limit-offset-anchor)/(limit-anchor);
        // The final bottom and tab elevations stay fixed at the stock bottom.
      } else depth+=offset;
      if(depth>thickness+EPS)throw Error(`${job.name}: requested depth exceeds the remaining stock thickness after surfacing.`);
      return 'Z'+(-depth).toFixed(3);
    })).join('');
  }).join('\n');
  return {...job,gcode};
}

export function surfaceReferencedJobs(jobs, thickness) {
  const offset=surfaceDepth(jobs);
  if(offset>=thickness-EPS&&offset)throw Error('Surfacing must leave positive stock thickness.');
  return surfaceFirst(jobs).map(job=>referenceJobToSurface(job,offset,thickness));
}
