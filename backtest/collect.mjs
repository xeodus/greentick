import { mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../watch-config.ts';
import { enumerate, gecko, get, protocol, read, seconds, write } from './capture.mjs';
import { assess, balances, jointWrite, response, rpcKeys, tradeUrl, verifyTrigger } from './assess.mjs';

const { values } = parseArgs({ options: { configs: {type:'string'}, expand: {type:'boolean'} } });
const watchlists = read('watchlists.json');
const cohort = enumerate(watchlists, read('discovery.json'));
const first = cohort.candidates.slice(0, protocol.budget.pilotCandidates);
const nowFile = (event) => `evidence/${event.symbol}-${event.seed.tx_hash}.json`;

async function collect(candidate) {
  const artifact = nowFile(candidate);
  if (existsSync(new URL(artifact, import.meta.url))) return read(artifact);
  const list = watchlists.find((item) => item.symbol === candidate.symbol);
  let config;
  try {
    if (!values.configs) throw new Error();
    config = loadConfig(resolve(values.configs, candidate.symbol + '.json'));
    if (config.mint !== list.mint || config.pools.length !== list.pools.length || config.pools.some((pool, index) =>
      pool.adapter !== protocol.triggerVenue || pool.address !== list.pools[index].address)) throw new Error();
  } catch {
    const data = { candidate, capture: null, assessment: { eligible: null, label: 'indeterminate',
      gaps: ['Frozen pool identifiers lack a validated vault and mint mapping.'], pools: [] } };
    write(artifact, data);
    return data;
  }
  const capture = { config, provenance: 'historical', seed: candidate.seed, responses: {} };
  const rpcUrl = new URL(process.env.GREENTICK_RPC_URL || 'https://api.mainnet-beta.solana.com');
  if (rpcUrl.protocol !== 'https:') throw Error('Use an HTTPS Solana endpoint.');
  let rpcCount = 0;
  let tradeCount = 0;

  async function rpc(key) {
    if (!Object.hasOwn(capture.responses, key) && rpcCount < protocol.budget.rpcCallsPerEvent) {
      const [method, ...params] = JSON.parse(key);
      rpcCount++;
      const result = await get(rpcUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      capture.responses[key] = result.error ? { status: 502, gap: result.error } : {
        body: Object.hasOwn(result.body ?? {}, 'result') ? { result: result.body.result } : { result: null },
      };
    }
    return response(capture, key)?.result;
  }

  await rpc(rpcKeys.tx(capture.seed.tx_hash));
  if (!verifyTrigger(capture)) {
    const start = seconds(capture.seed.block_timestamp);
    const cutoff = start + protocol.cutoffSeconds;
    const head = await rpc(rpcKeys.head);
    if (Number.isSafeInteger(head) && await rpc(rpcKeys.blockTime(head)) > cutoff) {
      for (const pool of config.pools) {
        for (const vault of [pool.quoteVault, pool.tokenVault]) {
          let before;
          for (let pageIndex = 0; pageIndex < protocol.budget.vaultPagesPerVault; pageIndex++) {
            const page = await rpc(rpcKeys.vault(vault, head, before));
            if (!Array.isArray(page) || !page.length || page.some((row) => row?.blockTime < start)) break;
            before = page.at(-1)?.signature;
            if (!before) break;
          }
        }
        const joint = jointWrite(capture, pool, start, cutoff, head);
        if (!joint.write) continue;
        const tx = await rpc(rpcKeys.tx(joint.write.signature));
        const reserve = balances(tx, pool, config.mint, config.tokenDecimals, 'post');
        if (!reserve || BigInt(reserve.quote) < BigInt(protocol.minQuoteLamports) || BigInt(reserve.token) === 0n) continue;
        let cursor;
        const visited = new Set();
        while (tradeCount < protocol.budget.coinGeckoTradeCallsPerEvent) {
          const url = tradeUrl(pool.address, start, cutoff, cursor);
          tradeCount++;
          const page = await gecko(url.split('/networks/solana')[1]);
          capture.responses[url] = page.error ? { status: 502, gap: page.error } : { body: page.body };
          if (assess(capture).pools.some((result) => result.pool === pool.address && result.verdict === 'pass')) break;
          cursor = page.body?.meta?.next_cursor;
          if (!cursor || visited.has(cursor)) break;
          visited.add(cursor);
        }
      }
    }
  }
  const data = { candidate, capture, assessment: assess(capture), requests: { rpc: rpcCount, trades: tradeCount } };
  write(artifact, data);
  return data;
}

mkdirSync(new URL('evidence/', import.meta.url), { recursive: true });
const pilot = [];
for (const candidate of first) pilot.push(await collect(candidate));
const pass = cohort.complete && pilot.length === protocol.budget.pilotCandidates &&
  pilot.every(({ assessment }) => assessment.eligible && assessment.label !== 'indeterminate');
if (values.expand && pass) {
  for (const candidate of cohort.candidates.slice(first.length)) await collect(candidate);
}
console.log(JSON.stringify({ candidates: cohort.candidates.length, pilotAttempted: pilot.length,
  gate: pass ? 'pass' : 'blocked', labels: pilot.map(({ candidate, assessment }) => ({ symbol: candidate.symbol, ...assessment })) }, null, 2));
