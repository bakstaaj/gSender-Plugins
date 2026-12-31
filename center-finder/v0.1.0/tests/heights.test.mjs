import test from 'node:test';
import assert from 'node:assert/strict';
import {probeHeights, heightAfterDownwardContact, boundedTravelHeight} from '../src/heights.mjs';

test('travel height retains a safe start and caps a start at the upper limit', () => {
  assert.equal(boundedTravelHeight({startZ:-10,minZ:-38,maxZ:-1,margin:0.5}),-10);
  assert.equal(boundedTravelHeight({startZ:-1,minZ:-38,maxZ:-1,margin:0.5}),-1.51);
  assert.throws(()=>boundedTravelHeight({startZ:0,minZ:-38,maxZ:-1,margin:0.5}));
  assert.throws(()=>boundedTravelHeight({startZ:0,minZ:-0.5,maxZ:0,margin:0.5}));
});

test('inter-contact travel returns to the recorded starting machine Z', () => {
  assert.deepEqual(probeHeights({startZ:-10, contactZ:-30, tipDiameter:3, maxZ:0}),
    {travelZ:-10, sideZ:-27, zeroZ:-30});
});
test('rejects starting Z at or below the side-probing height', () => {
  assert.throws(() => probeHeights({startZ:-28, contactZ:-30, tipDiameter:3, maxZ:0}));
  assert.throws(() => probeHeights({startZ:-27, contactZ:-30, tipDiameter:3, maxZ:0}));
});
test('rejects invalid dimensions and out-of-travel height', () => {
  assert.throws(() => probeHeights({startZ:1, contactZ:-30, tipDiameter:3, maxZ:0}));
  assert.throws(() => probeHeights({startZ:-10, contactZ:-30, tipDiameter:0, maxZ:0}));
});
test('a downward contact becomes the new Z zero and retracts 1D', () => {
  assert.deepEqual(heightAfterDownwardContact({startZ:-10, contactZ:-20, tipDiameter:3, maxZ:0}),
    {travelZ:-10, sideZ:-17, zeroZ:-20, retractZ:-17});
});
test('rejects a new contact too close to starting Z for the 1D retract', () => {
  assert.throws(() => heightAfterDownwardContact({startZ:-10, contactZ:-12, tipDiameter:3, maxZ:0}));
});
