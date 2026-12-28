import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseAbsoluteXYBounds, parseClosedContours, pointInPolygon, rebaseGcodeCoordinates, compensateGcode } from './heightmap.js';

test('a file origin outside the largest cut contour can be applied to a rectangular map', () => {
    const source = 'G21 G90 G54\nG0 X0 Y0 Z5\nG0 X10 Y10\nG1 Z-1 F100\nG1 X20 Y10\nG1 X20 Y20\nG1 X10 Y20\nG1 X10 Y10\nG0 Z5\nG0 X30 Y30\nG1 Z-1\nG1 X40 Y30\nG1 X40 Y40\nG1 X30 Y40\nG1 X30 Y30\nG0 Z5\n';
    const bounds = parseAbsoluteXYBounds(source);
    assert.equal(pointInPolygon({ x: 0, y: 0 }, parseClosedContours(source)[0]), false);
    const map = { originX: 0, originY: 0, lengthX: bounds.maxX - bounds.minX, lengthY: bounds.maxY - bounds.minY, pointsX: 5, pointsY: 5, directionX: 1, directionY: 1, referenceZ: 0, z: Array.from({ length: 5 }, () => Array(5).fill(0)), fullMachineCoverage: true };
    assert.match(compensateGcode(rebaseGcodeCoordinates(source, 0, 0), map, { x: 0, y: 0 }, 'G54', null), /G1/);
});

test('optional supplied file can be compensated with a flat rectangular map', { skip: !process.env.HEIGHTMAP_TEST_GCODE }, () => {
    const source = readFileSync(process.env.HEIGHTMAP_TEST_GCODE, 'utf8');
    const bounds = parseAbsoluteXYBounds(source);
    const map = { originX: 0, originY: 0, lengthX: bounds.maxX - bounds.minX, lengthY: bounds.maxY - bounds.minY, pointsX: 24, pointsY: 20, directionX: 1, directionY: 1, referenceZ: 0, z: Array.from({ length: 20 }, () => Array(24).fill(0)), fullMachineCoverage: true };
    assert.ok(compensateGcode(rebaseGcodeCoordinates(source, 0, 0), map, { x: 0, y: 0 }, 'G54', null).length);
});
