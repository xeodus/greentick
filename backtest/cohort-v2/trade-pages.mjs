import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tradeUrl } from '../assess.mjs';

const here = new URL('./', import.meta.url);
const read = (name) => JSON.parse(readFileSync(new URL(name, here), 'utf8'));
const destination = new URL('cutoff-trades.json', here);
if (existsSync(destination)) throw Error('Cutoff trade pages are already captured.');
const key = process.env.COINGECKO_API_KEY;
if (!key || /[\r\n]/.test(key)) throw Error('Set COINGECKO_API_KEY in the environment.');
const selection = read('selection.json');
const protocol = read('protocol.json');
const evidence = JSON.parse(gunzipSync(readFileSync(new URL('evidence.json.gz', here))));
if (selection.blocked || evidence.length !== 3 || evidence.some((row, i) =>
    JSON.stringify(row.candidate) !== JSON.stringify(selection.candidates[i]))) throw Error('Expected exactly the three frozen withdrawals.');
const output = [];
for (const row of evidence) {
  const time = Date.parse(row.candidate.seed.block_timestamp) / 1000;
  const responses = {};
  for (const pool of row.candidate.list.pools) {
    const url = tradeUrl(pool.address, time, row.cutoff);
    if (Object.hasOwn(row.capture.responses, url) || row.requests.length + Object.keys(responses).length >= protocol.budget.evidenceRequestsPerEvent) continue;
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000), headers: { 'x-cg-pro-api-key': key } });
      if (!response.ok) { responses[url] = { status: response.status }; continue; }
      const body = await response.json();
      responses[url] = { body: {
        data: Array.isArray(body.data) ? body.data.map((item) => {
          const { tx_hash, block_number, block_timestamp, volume_in_usd, from_token_address, to_token_address, is_anomalous } = item?.attributes ?? {};
          return { id: item?.id, attributes: { tx_hash, block_number, block_timestamp, volume_in_usd,
            from_token_address, to_token_address, is_anomalous } };
        }) : null,
        more: body.meta?.next_cursor != null,
        meta: body.meta?.next_cursor === null ? { next_cursor: null } : {},
      } };
    } catch {
      responses[url] = { status: 502, gap: 'Cutoff trade request unavailable within five seconds.' };
    }
  }
  output.push({ signature: row.candidate.seed.tx_hash, responses });
}
writeFileSync(destination, JSON.stringify(output, null, 2) + '\n', {flag:'wx'});
console.log(JSON.stringify(output.map(({signature,responses}) => ({
  signature, queries: Object.values(responses).map(({status,body}) => ({status: status ?? 200, rows: body?.data?.length, more: body?.more})),
})), null, 2));
