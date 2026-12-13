import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const { seed } = JSON.parse(readFileSync(join(root, 'gate-1-events.json'), 'utf8'));

function probe(t, breakControl = false) {
  const dir = mkdtempSync(join(tmpdir(), 'greentick-probe-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'curl'), `#!${process.execPath}
    const fs = require('node:fs');
    if (fs.readFileSync(0, 'utf8') !== 'x-cg-pro-api-key: synthetic-key\\n') process.exit(9);
    const url = new URL(process.argv.at(-1));
    const address = url.pathname.split('/')[7];
    const now = Math.floor(Date.now() / 1000) - 600;
    const iso = (seconds) => new Date(seconds * 1000).toISOString().replace('.000', '');
    const seed = ${JSON.stringify(seed)};
    const recent = { tx_hash: 'synthetic-event', block_number: 123, block_timestamp: iso(now), volume_in_usd: '25000', kind: 'remove' };
    const early = { ...recent, block_timestamp: '2025-01-01T00:00:00Z' };
    const small = { ...recent, volume_in_usd: '24999.99' };
    const trade = { tx_hash: 'synthetic-trade', block_number: 124, block_timestamp: iso(Number(url.searchParams.get('from')) + 1),
      volume_in_usd: '4', is_anomalous: false,
      from_token_address: 'So11111111111111111111111111111111111111112',
      to_token_address: '6N7aaD1NdJoxXGKVAPdt2Ajbnz862e2dXFt426YPNaKb' };
    let status = 200;
    let rows;
    let cursor = null;
    if (address === 'G9YxfMcZQiW7EmsU1Asxuomcm5iQrBDKpbozuTM2iwne') {
      rows = url.searchParams.has('volume_in_usd_greater_than') ? (${breakControl} ? [] : [seed]) : [seed, small];
    } else if (address === 'JCpiRDLFJxdEPsd1rb6Y1xqPRsxwgkdfXKuW53yZWA3P') {
      status = 429;
      rows = [];
    } else if (url.pathname.endsWith('/trades/range')) {
      rows = [trade, { ...trade, is_anomalous: true }];
      cursor = 'synthetic-pagination';
    } else if (address === '84iehq71RbZSxUsaUTwKBDN2xK93GqK8x8hGDyZhugg2') {
      rows = [small, early, recent];
    } else {
      rows = [early];
    }
    process.stdout.write(JSON.stringify({ data: rows.map(attributes => ({ attributes })), meta: { next_cursor: cursor } }) + '\\n' + status);
  `, { mode: 0o700 });
  const result = spawnSync('bash', ['gate-1-covered-probe.sh', 'audit'], {
    cwd: root,
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, COINGECKO_API_KEY: 'synthetic-key' },
    encoding: 'utf8',
  });
  assert.doesNotMatch(result.stdout, /synthetic-key|synthetic-pagination/);
  return { status: result.status, rows: result.stdout.trim().split('\n').map((line) => JSON.parse(line)) };
}

test('audit reports transport, raw rows, filter rows, exact control match and cursor independently', (t) => {
  const { status, rows } = probe(t);
  assert.equal(status, 0);
  const [baseline, filtered, control, event, trade] = rows;
  assert.equal(baseline.rawRows, 2);
  assert.equal(baseline.postFilterRows, 1);
  assert.equal(baseline.knownSignatureRawMatches, 1);
  assert.equal(filtered.knownControlMatch, true);
  assert.equal(filtered.rawRows, 1);
  assert.equal(control.control, 'passed');
  assert.equal(event.rawRows, 3);
  assert.equal(event.materialRows, 2);
  assert.equal(event.postFilterRows, 1);
  assert.equal(trade.rawRows, 2);
  assert.equal(trade.postFilterRows, 1);
  assert.equal(trade.trade.tx_hash, 'synthetic-trade');
  assert.equal(trade.pagination.cursorRemaining, true);
  assert.equal(rows.at(-1).httpStatus, '429');
  assert.equal(rows.at(-1).rawRows, null);
});

test('audit stops before candidates if the provider filter loses the known IRENE row', (t) => {
  const { status, rows } = probe(t, true);
  assert.equal(status, 1);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].knownSignatureRawMatches, 1);
  assert.equal(rows[1].httpStatus, '200');
  assert.equal(rows[1].rawRows, 0);
  assert.deepEqual(rows[2], { control: 'failed', search: 'skipped' });
});
