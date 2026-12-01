#!/usr/bin/env node
import { openSync, closeSync, fstatSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, stripVTControlCharacters } from 'node:util';

const MAX_JOBS = 256;
const MAX_INPUT = 1024 * 1024;
const KEY = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const own = Object.hasOwn;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isScalar(value) {
  return typeof value === 'boolean' || Number.isFinite(value) ||
    (typeof value === 'string' && value.length <= 512 && !value.includes('$' + '{{'));
}

function validateFields(fields, label, { allowEmpty = false } = {}) {
  if (!isObject(fields) || (!allowEmpty && Object.keys(fields).length === 0)) {
    throw new Error(label + ' must be a nonempty object.');
  }
  for (const [name, value] of Object.entries(fields)) {
    if (!KEY.test(name) || !isScalar(value)) {
      throw new Error(label + ' needs identifier keys and literal string, number, or boolean values.');
    }
  }
}

function clauses(list, name) {
  if (!Array.isArray(list) || list.length > MAX_JOBS) {
    throw new Error(name + ' must be an array with at most ' + MAX_JOBS + ' entries.');
  }
  for (const [i, entry] of list.entries()) validateFields(entry, name + '[' + i + ']');
  return list;
}

function matches(row, fields) {
  return Object.entries(fields).every(([key, value]) => own(row, key) && row[key] === value);
}

export function expandMatrix(matrix) {
  if (!isObject(matrix)) throw new Error('Matrix must be an object with axis arrays, include, or exclude.');
  const { include = [], exclude = [], ...axes } = matrix;
  clauses(include, 'include');
  clauses(exclude, 'exclude');
  const entries = Object.entries(axes);
  let grid = [{}];

  for (const [axis, values] of entries) {
    if (!KEY.test(axis) || !Array.isArray(values) || values.length === 0 || !values.every(isScalar)) {
      throw new Error('Every axis needs an identifier key and a nonempty array of literal scalar values.');
    }
    if (grid.length * values.length > MAX_JOBS) throw new Error('Matrix exceeds the 256-job expansion limit.');
    grid = grid.flatMap(row => values.map(value => ({ ...row, [axis]: value })));
  }

  // Include entries may extend surviving original rows. Additional rows never become originals.
  const base = entries.length ? grid.filter(row => !exclude.some(rule => matches(row, rule))) : [];
  const expanded = base.map(row => ({ ...row }));
  const extra = [];
  for (const rule of include) {
    let merged = false;
    for (const [i, original] of base.entries()) {
      const compatible = Object.entries(rule).every(([key, value]) => !own(original, key) || original[key] === value);
      if (compatible) {
        expanded[i] = { ...expanded[i], ...rule };
        merged = true;
      }
    }
    if (!merged) extra.push({ ...rule });
  }

  if (expanded.length + extra.length > MAX_JOBS) throw new Error('Matrix exceeds the 256-job expansion limit.');
  if (entries.length === 0 && include.length === 0) throw new Error('Matrix needs at least one axis or include entry.');
  return [...expanded, ...extra];
}

function countVariants(rows, by) {
  const counts = new Map();
  for (const row of rows) {
    const keys = by ?? Object.keys(row).sort();
    // Projected fields are explicit. A typo or a sparse include cannot silently pass a gate.
    if (keys.some(key => !own(row, key))) {
      throw new Error('A job lacks a field from --by. Supply that field in every variant or compare complete rows.');
    }
    const fields = Object.fromEntries(keys.map(key => [key, row[key]]));
    const key = JSON.stringify(fields);
    const count = counts.get(key)?.count ?? 0;
    counts.set(key, { fields, count: count + 1 });
  }
  return counts;
}

export function diffMatrices(beforeMatrix, afterMatrix, { by, requirements = [], failOnDrop = false } = {}) {
  if (by !== undefined && (!Array.isArray(by) || !by.length ||
      new Set(by).size !== by.length || by.some(key => typeof key !== 'string' || !KEY.test(key)))) {
    throw new Error('--by needs a comma-separated list of distinct identifiers.');
  }
  clauses(requirements, 'requirements');
  const before = expandMatrix(beforeMatrix);
  const after = expandMatrix(afterMatrix);
  const left = countVariants(before, by);
  const right = countVariants(after, by);
  const added = [];
  const removed = [];
  for (const key of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    const oldCount = left.get(key)?.count ?? 0;
    const newCount = right.get(key)?.count ?? 0;
    if (newCount > oldCount) added.push({ fields: right.get(key).fields, count: newCount - oldCount });
    if (oldCount > newCount) removed.push({ fields: left.get(key).fields, count: oldCount - newCount });
  }
  const unmet = requirements.filter(rule => !after.some(row => matches(row, rule)));
  const passed = unmet.length === 0 && (!failOnDrop || removed.length === 0);
  return {
    format: 1, beforeJobs: before.length, afterJobs: after.length, by: by ?? null,
    added, removed, unmet, failOnDrop, passed,
  };
}

function readJson(file) {
  const fd = openSync(file, 'r');
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > MAX_INPUT) throw new Error('Inputs must be regular JSON files of at most 1 MiB.');
    const buffer = Buffer.alloc(info.size + 1);
    let count = 0;
    while (count < buffer.length) {
      const read = readSync(fd, buffer, count, buffer.length - count, null);
      if (read === 0) break;
      count += read;
    }
    if (count !== info.size) throw new Error('Input changed while it was being read.');
    try {
      return JSON.parse(buffer.toString('utf8', 0, count).replace(/^\uFEFF/, ''));
    } catch {
      throw new Error('Could not parse JSON from ' + JSON.stringify(file) + '.');
    }
  } finally {
    closeSync(fd);
  }
}

const HELP = [
  'Matrix Coverage Diff',
  '',
  '  node matrix-coverage-diff.mjs diff BEFORE.json AFTER.json [--by os,node]',
  '      [--require REQUIRED.json] [--fail-on-drop] [--json]',
  '  node matrix-coverage-diff.mjs expand MATRIX.json',
  '  node matrix-coverage-diff.mjs demo [--json]',
  '',
  'Matrix files contain resolved strategy.matrix JSON objects.',
  'A requirements file contains an array of expected partial job objects.',
  'Exit 0 for a passing comparison, 1 for a failed gate, or 2 for invalid input.',
].join('\n');

function printDiff(report, json) {
  if (json) return console.log(JSON.stringify(report, null, 2));
  if (report.synthetic) console.log('Synthetic example');
  console.log('Jobs: ' + report.beforeJobs + ' → ' + report.afterJobs);
  for (const row of report.removed) console.log('- ' + JSON.stringify(row.fields) + ' × ' + row.count);
  for (const row of report.added) console.log('+ ' + JSON.stringify(row.fields) + ' × ' + row.count);
  for (const rule of report.unmet) console.log('Missing required variant ' + JSON.stringify(rule));
  console.log('Gate: ' + (report.passed ? 'pass' : 'fail'));
}

function main(args) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      by: { type: 'string' }, require: { type: 'string' }, 'fail-on-drop': { type: 'boolean' },
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || args.length === 0) return console.log(HELP);
  const [command, ...files] = positionals;
  const diffOnly = own(values, 'by') || own(values, 'require') || own(values, 'fail-on-drop');
  if (command === 'expand' && files.length === 1 && !diffOnly) {
    return console.log(JSON.stringify(expandMatrix(readJson(files[0])), null, 2));
  }
  if (command === 'demo' && files.length === 0 && !diffOnly) {
    const base = { os: ['ubuntu-latest', 'windows-latest'], node: [22, 24] };
    const after = { ...base, exclude: [{ os: 'windows-latest', node: 22 }],
      include: [{ os: 'macos-latest', node: 24 }] };
    const report = diffMatrices(base, after, { requirements: [{ os: 'windows-latest', node: 22 }] });
    // A failed gate is part of the bundled demonstration.
    return printDiff({ synthetic: true, ...report }, values.json);
  }
  if (command !== 'diff' || files.length !== 2) throw new Error('Invalid arguments. See --help.');
  const report = diffMatrices(readJson(files[0]), readJson(files[1]), {
    by: values.by?.split(',').map(key => key.trim()),
    requirements: own(values, 'require') ? readJson(values.require) : [],
    failOnDrop: values['fail-on-drop'] ?? false,
  });
  printDiff(report, values.json);
  process.exitCode = report.passed ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    const diagnostic = stripVTControlCharacters(error.message).replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ');
    console.error('matrix-coverage-diff: ' + diagnostic);
    process.exitCode = 2;
  }
}
