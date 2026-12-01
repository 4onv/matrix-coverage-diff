import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { diffMatrices, expandMatrix } from '../matrix-coverage-diff.mjs';

const binary = fileURLToPath(new URL('../matrix-coverage-diff.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [binary, ...args], { encoding: 'utf8' });

test('expands Cartesian rows and applies partial exclusions', () => {
  assert.deepEqual(expandMatrix({
    os: ['linux', 'windows'], node: [22, 24], exclude: [{os: 'windows'}],
  }), [{os: 'linux', node: 22}, {os: 'linux', node: 24}]);
});

test('merges include values only into compatible originals, then appends unmatched entries', () => {
  assert.deepEqual(expandMatrix({
    fruit: ['apple', 'pear'], include: [
      {color: 'green'}, {fruit: 'apple', color: 'red'}, {fruit: 'banana'}, {fruit: 'banana', color: 'yellow'},
    ],
  }), [
    {fruit: 'apple', color: 'red'}, {fruit: 'pear', color: 'green'},
    {fruit: 'banana'}, {fruit: 'banana', color: 'yellow'},
  ]);
});

test('include can restore an excluded concrete combination', () => {
  assert.deepEqual(expandMatrix({
    os: ['linux', 'windows'], node: [22], exclude: [{os: 'windows'}],
    include: [{os: 'windows', node: 22, channel: 'legacy'}],
  }), [{os: 'linux', node: 22}, {os: 'windows', node: 22, channel: 'legacy'}]);
});

test('include-only matrices preserve duplicate jobs', () => {
  const examples = [{node: 22}, {node: 22}, {node: 24}];
  assert.deepEqual(expandMatrix({include: examples}), examples);
  const report = diffMatrices({include: examples}, {node: [22, 24]}, {failOnDrop: true});
  assert.deepEqual(report.removed, [{fields: {node: 22}, count: 1}]);
  assert.equal(report.passed, false);
});

test('stable counts detect an equal-size coverage swap', () => {
  const report = diffMatrices(
    {os: ['linux', 'windows'], node: [22, 24]},
    {os: ['linux', 'windows'], node: [22, 24], exclude: [{os: 'windows', node: 22}],
      include: [{os: 'mac', node: 24}]},
    {by: ['os', 'node'], requirements: [{os: 'windows', node: 22}]},
  );
  assert.equal(report.beforeJobs, 4);
  assert.equal(report.afterJobs, 4);
  assert.deepEqual(report.removed, [{fields: {os: 'windows', node: 22}, count: 1}]);
  assert.deepEqual(report.added, [{fields: {os: 'mac', node: 24}, count: 1}]);
  assert.deepEqual(report.unmet, [{os: 'windows', node: 22}]);
  assert.equal(report.passed, false);
});

test('projection ignores metadata while requirements can check the full row', () => {
  const left = {include: [{os: 'linux', channel: 'stable'}]};
  const right = {include: [{channel: 'nightly', os: 'linux'}]};
  const report = diffMatrices(left, right, {
    by: ['os'], requirements: [{channel: 'stable'}, {os: 'linux'}], failOnDrop: true,
  });
  assert.deepEqual(report.added, []);
  assert.deepEqual(report.removed, []);
  assert.deepEqual(report.unmet, [{channel: 'stable'}]);
  assert.equal(report.passed, false);
  assert.equal(diffMatrices(left, right).removed.length, 1);
});

test('ignores key and job order while preserving exact scalar types', () => {
  const report = diffMatrices(
    {include: [{os: 'linux', node: 24}, {os: 'mac', node: 22}]},
    {include: [{node: 22, os: 'mac'}, {node: '24', os: 'linux'}]},
  );
  assert.deepEqual(report.removed, [{fields: {node: 24, os: 'linux'}, count: 1}]);
  assert.deepEqual(report.added, [{fields: {node: '24', os: 'linux'}, count: 1}]);
  assert.equal(report.passed, true);
});

test('rejects dynamic, oversized, sparse, and malformed inputs', () => {
  for (const invalid of [null, {}, {node: 20}, {node: []}, {node: [{version: 22}]},
    {node: ['$' + '{{ inputs.node }}']}, {node: [22], exclude: [{}]}, {include: 'bad'}]) {
    assert.throws(() => expandMatrix(invalid));
  }
  assert.throws(() => expandMatrix({os: Array(257).fill('a')}), /256-job/);
  assert.throws(() => expandMatrix({node: Array(256).fill(22), include: [{node: 24}]}), /256-job/);
  assert.throws(() => diffMatrices({os:['a']}, {include:[{node:22}]}, {by:['os']}), /lacks a field/);
  assert.throws(() => diffMatrices({os:['a']}, {os:['a']}, {by:['os', 'os']}), /distinct/);
  assert.throws(() => diffMatrices({os:['a']}, {os:['a']}, {requirements:[{}]}), /nonempty/);
});

test('handles special own property names without inherited values', () => {
  const matrix = JSON.parse('{"__proto__":["a"],"constructor":[22]}');
  const [row] = expandMatrix(matrix);
  assert.equal(Object.getPrototypeOf(row), Object.prototype);
  assert.equal(Object.hasOwn(row, '__proto__'), true);
  assert.equal(row.__proto__, 'a');
  assert.equal(row.constructor, 22);
  assert.equal(diffMatrices(matrix, matrix, {by:['__proto__']}).passed, true);
});

test('CLI returns 0, 1, and 2 for passing, failing, and invalid inputs', t => {
  const temp = mkdtempSync(join(tmpdir(), 'matrix diff '));
  t.after(() => rmSync(temp, {recursive:true, force:true}));
  const file = (name, data) => {
    const path = join(temp, name);
    writeFileSync(path, data);
    return path;
  };
  const left = file('before.json', '\uFEFF{"os":["linux","windows"]}');
  const right = file('after.json', '{"os":["linux","mac"]}');
  const required = file('requirements.json', '[{"os":"windows"}]');
  assert.equal(run('diff', left, right).status, 0);
  const fail = run('diff', left, right, '--require', required, '--json');
  assert.equal(fail.status, 1);
  assert.deepEqual(JSON.parse(fail.stdout).unmet, [{os:'windows'}]);
  assert.equal(run('diff', left, right, '--fail-on-drop').status, 1);
  assert.equal(run('diff', left, file('bad.json', '{')).status, 2);
  assert.equal(run('expand', file('large.json', ' '.repeat(1024 * 1024 + 1))).status, 2);
  assert.deepEqual(JSON.parse(run('expand', right).stdout), [{os:'linux'},{os:'mac'}]);
});

test('portable demo clearly labels synthetic data and demonstrates a failed gate', () => {
  const result = run('demo', '--json');
  assert.equal(result.status, 0);
  const report = JSON.parse(result.stdout);
  assert.equal(report.synthetic, true);
  assert.equal(report.passed, false);
  assert.equal(report.afterJobs, report.beforeJobs);
});
