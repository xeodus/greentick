import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syntheticRecovery, syntheticWithdrawal } from './scripts/demo-fixtures.mjs';

const dir = mkdtempSync(join(tmpdir(), 'greentick-demo-'));
try {
  const state = join(dir, 'state.sqlite');
  const fixture = join(dir, 'synthetic.json');
  const run = (...args) => execFileSync(process.execPath, ['replay.ts', '--state', state, ...args],
    { cwd: new URL('./', import.meta.url), stdio: 'inherit' });
  run();
  console.log();
  run('--case', 'pump');
  console.log();
  writeFileSync(fixture, JSON.stringify(syntheticWithdrawal()));
  run('--fixture', fixture);
  console.log();
  writeFileSync(fixture, JSON.stringify({ ...syntheticWithdrawal(), coinGecko: null }));
  run('--fixture', fixture);
  console.log();
  writeFileSync(fixture, JSON.stringify(syntheticRecovery()));
  run('--fixture', fixture);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
