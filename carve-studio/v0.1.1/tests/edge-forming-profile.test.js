import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EDGE_BEAD_STATIONS, edgeProfileDepth, edgeProfileOffsets, edgeProfileSlope, edgeProfileRoughDepth } from '../src/edge-forming-profile.js';

test('edge bead starts with a shallow channel, rises to stock surface, then sweeps down and drops full depth', () => {
  const height = 8;
  const { channelEnd, crest, drop, channelDepth } = EDGE_BEAD_STATIONS;
  const channel = height * channelDepth;

  assert.equal(edgeProfileDepth('edge-bead', 0, height, 8), channel);
  assert.equal(edgeProfileDepth('edge-bead', channelEnd, height, 8), channel);
  assert.ok(edgeProfileDepth('edge-bead', (channelEnd + crest) / 2, height, 8) < channel);
  assert.equal(edgeProfileDepth('edge-bead', crest, height, 8), 0);
  assert.ok(edgeProfileDepth('edge-bead', (crest + drop) / 2, height, 8) > 0);
  assert.ok(edgeProfileDepth('edge-bead', drop - 1e-5, height, 8) < channel);
  assert.equal(edgeProfileDepth('edge-bead', drop, height, 8), height);
  assert.equal(edgeProfileDepth('edge-bead', 1, height, 8), height);
});

test('edge-bead toolpath stations include all channel, crest and drop transitions', () => {
  const width = 8;
  const offsets = edgeProfileOffsets(width, 0.2, 'edge-bead');
  for (const fraction of [EDGE_BEAD_STATIONS.channelEnd, EDGE_BEAD_STATIONS.crest, EDGE_BEAD_STATIONS.drop]) {
    assert.ok(offsets.includes(Number((width * fraction).toFixed(6))));
  }
  assert.equal(offsets[0], 0);
  assert.equal(offsets.at(-1), width);
  assert.deepEqual(offsets, [...offsets].sort((a, b) => a - b));
});


test('edge bead finishing compensation follows the surface normal', () => {
  const {channelEnd,crest} = EDGE_BEAD_STATIONS;
  assert.equal(edgeProfileSlope('edge-bead', 0, 8, 8), 0);
  assert.ok(edgeProfileSlope('edge-bead', 8*(channelEnd+crest)/2, 8, 8) < 0);
  assert.equal(edgeProfileSlope('edge-bead', 8*crest, 8, 8), 0);
  assert.ok(edgeProfileSlope('edge-bead', 8*(crest+.15), 8, 8) > 0);
});

test('edge bead roughing stays above the desired surface around the crest', () => {
  const {crest} = EDGE_BEAD_STATIONS;
  const width=8, height=8, toolDiameter=3;
  const intervalStart=width*crest-toolDiameter/2;
  assert.equal(edgeProfileRoughDepth('edge-bead', intervalStart, height, width, toolDiameter), 0);
  assert.ok(edgeProfileRoughDepth('edge-bead', 0, height, width, toolDiameter) > 0);
});
