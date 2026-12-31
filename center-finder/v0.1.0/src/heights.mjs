// Machine-coordinate Z heights. This module plans heights only; it does not
// issue motion commands or establish that fixtures are clear.
export function boundedTravelHeight({startZ, minZ, maxZ, margin}) {
  if (![startZ, minZ, maxZ, margin].every(Number.isFinite) || margin < 0 || maxZ <= minZ || startZ < minZ || startZ > maxZ) {
    throw new Error('Starting Z or reported machine Z limits are invalid.');
  }
  // Leave 0.01 mm beyond the existing margin for command rounding.
  const travelZ = Math.min(startZ, maxZ - margin - 0.01);
  if (travelZ < minZ + margin) throw new Error('No safe Z travel height remains within the reported limits.');
  return travelZ;
}
export function probeHeights({startZ, contactZ, tipDiameter, maxZ}) {
  if (![startZ, contactZ, tipDiameter, maxZ].every(Number.isFinite) || tipDiameter <= 0) {
    throw new Error('Starting Z, contact Z, tip diameter and Z limit must be valid.');
  }
  const sideZ = contactZ + tipDiameter;
  if (sideZ >= startZ) throw new Error('Starting Z must be above the 1D side-probing height.');
  if (startZ > maxZ || sideZ > maxZ) throw new Error('The requested height exceeds machine Z travel.');
  return {travelZ: startZ, sideZ, zeroZ: contactZ};
}

// Use the latched probe contact, not the final stopped position. The caller
// must confirm Idle and a successful probe report before using this plan.
export function heightAfterDownwardContact({startZ, contactZ, tipDiameter, maxZ}) {
  const heights = probeHeights({startZ, contactZ, tipDiameter, maxZ});
  return {...heights, retractZ: heights.sideZ};
}
