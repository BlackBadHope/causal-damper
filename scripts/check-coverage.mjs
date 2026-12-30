#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const threshold = Number(process.env.COVERAGE_THRESHOLD || 90);

const testDir = path.join(repoRoot, 'test');
const testFiles = fs
  .readdirSync(testDir)
  .filter((f) => f.endsWith('.test.mjs'))
  .sort()
  .map((f) => path.join('test', f));

const args = ['--test', '--experimental-test-coverage', '--test-reporter=lcov', ...testFiles];
const result = spawnSync(process.execPath, args, {
  cwd: repoRoot,
  encoding: 'utf8',
  maxBuffer: 20 * 1024 * 1024,
});

if (result.stderr) process.stderr.write(result.stderr);
if (result.status !== 0) {
  console.error(`Test suite failed with exit code ${result.status}`);
  process.exit(result.status ?? 1);
}

const records = [];
let current = null;
for (const rawLine of (result.stdout || '').split(/\r?\n/)) {
  const line = rawLine.trim();
  if (line.startsWith('SF:')) {
    const sf = line.slice(3).replace(/\\/g, '/');
    const rel = path.isAbsolute(sf)
      ? path.relative(repoRoot, sf).replace(/\\/g, '/')
      : sf;
    current = { file: rel, lf: 0, lh: 0 };
  } else if (line.startsWith('LF:') && current) {
    current.lf = Number(line.slice(3));
  } else if (line.startsWith('LH:') && current) {
    current.lh = Number(line.slice(3));
  } else if (line === 'end_of_record' && current) {
    records.push(current);
    current = null;
  }
}

const sourceRecords = records.filter(
  (r) => r.file === 'analyze_repo.mjs' || r.file.startsWith('src/'),
);

if (sourceRecords.length === 0) {
  console.error('Coverage parser found 0 production source records.');
  process.exit(1);
}

let totalLines = 0;
let hitLines = 0;
console.log('Production line coverage (src/ + analyze_repo.mjs):');
for (const rec of sourceRecords.sort((a, b) => a.file.localeCompare(b.file))) {
  totalLines += rec.lf;
  hitLines += rec.lh;
  const pct = rec.lf > 0 ? ((rec.lh / rec.lf) * 100).toFixed(2) : '100.00';
  console.log(`  ${rec.file.padEnd(28)} ${String(rec.lh).padStart(4)}/${String(rec.lf).padEnd(4)} (${pct}%)`);
}

const totalPct = totalLines > 0 ? (hitLines / totalLines) * 100 : 100;
console.log(`TOTAL source line coverage: ${hitLines}/${totalLines} (${totalPct.toFixed(2)}%) [threshold: ${threshold}%]`);

if (totalPct < threshold) {
  console.error(`FAIL: line coverage ${totalPct.toFixed(2)}% is below required ${threshold}%`);
  process.exit(1);
}
console.log('PASS: line coverage meets threshold.');
