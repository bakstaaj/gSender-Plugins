// Center calculations are independent of controller commands.
function solve(matrix, vector) {
  const n = vector.length;
  const a = matrix.map((row, i) => [...row, vector[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let i = col + 1; i < n; i++) if (Math.abs(a[i][col]) > Math.abs(a[pivot][col])) pivot = i;
    if (Math.abs(a[pivot][col]) < 1e-9) throw new Error('Contacts do not determine a unique center.');
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const divisor = a[col][col];
    for (let j = col; j <= n; j++) a[col][j] /= divisor;
    for (let i = 0; i < n; i++) if (i !== col) {
      const factor = a[i][col];
      for (let j = col; j <= n; j++) a[i][j] -= factor * a[col][j];
    }
  }
  return a.map(row => row[n]);
}
function leastSquares(rows, values) {
  const n = rows[0].length;
  return solve(Array.from({length:n}, (_, i) => Array.from({length:n}, (_, j) => rows.reduce((s, r) => s + r[i] * r[j], 0))),
    Array.from({length:n}, (_, i) => rows.reduce((s, r, k) => s + r[i] * values[k], 0)));
}
function validate(points, minimum = 4) {
  if (!Array.isArray(points) || points.length < minimum || points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) throw new Error(`At least ${minimum} valid contacts are required.`);
}
export function circleCenter(points) {
  validate(points);
  const ox = points.reduce((s,p) => s+p.x,0)/points.length;
  const oy = points.reduce((s,p) => s+p.y,0)/points.length;
  const rows = points.map(p => [2*(p.x-ox), 2*(p.y-oy), 1]);
  const values = points.map(p => (p.x-ox)**2 + (p.y-oy)**2);
  const [x,y,c] = leastSquares(rows, values);
  const radius = Math.sqrt(c+x*x+y*y);
  if (!Number.isFinite(radius) || radius <= 0) throw new Error('Invalid fitted circle.');
  const residual = Math.sqrt(points.reduce((s,p) => s+(Math.hypot(p.x-ox-x,p.y-oy-y)-radius)**2,0)/points.length);
  return {x:x+ox,y:y+oy,radius,residual};
}
// Polygon contacts must have known outward unit face normals. Four arbitrary
// contacts alone do not establish the orientation of every regular polygon.
export function regularPolygonCenter(points) {
  validate(points, 3);
  const rows = points.map(p => {
    if (!Number.isFinite(p.nx) || !Number.isFinite(p.ny) || Math.abs(Math.hypot(p.nx,p.ny)-1)>1e-6) throw new Error('Each contact needs a unit face normal.');
    return [p.nx,p.ny,1];
  });
  const [x,y,offset] = leastSquares(rows, points.map(p => p.nx*p.x+p.ny*p.y));
  const residual = Math.sqrt(points.reduce((s,p) => s+(p.nx*(p.x-x)+p.ny*(p.y-y)-offset)**2,0)/points.length);
  return {x,y,offset,residual};
}
export function rectangleCenter(points) {
  validate(points);
  const sides = Object.fromEntries(['north','south','east','west'].map(side => [side,points.filter(p => p.side===side)]));
  if (Object.values(sides).some(group => !group.length)) throw new Error('Rectangle requires contacts on all four sides.');
  const mean = (group, axis) => group.reduce((s,p) => s+p[axis],0)/group.length;
  const west=mean(sides.west,'x'), east=mean(sides.east,'x'), south=mean(sides.south,'y'), north=mean(sides.north,'y');
  if (!(west<east && south<north)) throw new Error('Rectangle contacts have invalid side ordering.');
  return {x:(west+east)/2,y:(south+north)/2};
}
