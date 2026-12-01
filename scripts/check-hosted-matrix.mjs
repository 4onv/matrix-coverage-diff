import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { expandMatrix } from '../matrix-coverage-diff.mjs';

const expected = expandMatrix(JSON.parse(readFileSync(new URL('../examples/hosted-matrix.json', import.meta.url))));
const actual = JSON.parse(process.env.ACTUAL_ROW);
assert.equal(expected.length, Number(process.env.ACTUAL_TOTAL));
const normalize = row => Object.entries(row).sort(([left], [right]) => left.localeCompare(right));
assert.ok(expected.some(row => JSON.stringify(normalize(row)) === JSON.stringify(normalize(actual))),
  'Unexpected GitHub matrix row: ' + JSON.stringify(actual));
console.log('Verified hosted matrix row and job count.');
