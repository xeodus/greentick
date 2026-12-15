import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assess, balances, belongsToPool, jointWrite, response, rpcKeys, tradeUrl, verifyTrigger } from '../assess.mjs';
import { replay } from '../run.mjs';

const here = new URL('./', import.meta.url);
const read = (file) => JSON.parse(readFileSync(new URL(file, here), 'utf8'));
const save = (file, data) => writeFileSync(new URL(file, here), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
const protocol = read('protocol.json');
const protocolSha256 = createHash('sha256').update(readFileSync(new URL('protocol.json', here))).digest('hex');
if (protocolSha256 !== 'e4bcd5db339f7120f1c2e062a7f49f8d8ef53bdd3a21b8542064a7dc6d1c0ada') throw Error('Frozen protocol changed.');
const control = readFileSync(new URL('irene-control.jsonl', here), 'utf8').trim().split('\n').map(JSON.parse);
if (control.length !== 2 || !control.every((row) => row.httpStatus === '200' && row.knownControlMatch &&
    !row.pagination.cursorRemaining) || control[0].serverVolumeFilter || !control[1].serverVolumeFilter) {
  throw Error('Authenticated control did not pass.');
}
const selection = read('selection.json');
const feeds = read('feeds.json');
const { budget, quoteMint } = protocol;
const evidenceFile = new URL('evidence.json.gz', here);
const pump = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const discriminator = createHash('sha256').update('account:Pool').digest().subarray(0, 8);
const mintPair = (a, b, mint) => [a, b].sort().join('/') === [mint, quoteMint].sort().join('/');
const geckoRoot = 'https://pro-api.coingecko.com/api/v3/onchain/networks/solana';

function base58(bytes) {
  let n = BigInt('0x' + bytes.toString('hex'));
  let result = '';
  while (n) {
    result = alphabet[Number(n % 58n)] + result;
    n /= 58n;
  }
  for (const byte of bytes) { if (byte !== 0) break; result = '1' + result; }
  return result;
}

function triggerIdentity(tx, address, mint) {
  const keys = tx?.transaction?.message?.accountKeys;
  const rows = tx?.meta?.postTokenBalances;
  if (!Array.isArray(keys) || !Array.isArray(rows)) return null;
  const vault = (expectedMint) => {
    const matches = rows.filter((row) => row.owner === address && row.mint === expectedMint);
    return matches.length === 1 ? matches[0] : null;
  };
  const quote = vault(quoteMint), token = vault(mint);
  const quoteVault = keys[quote?.accountIndex]?.pubkey, tokenVault = keys[token?.accountIndex]?.pubkey;
  if (!quoteVault || !tokenVault || quote?.uiTokenAmount?.decimals !== 9 || !Number.isInteger(token?.uiTokenAmount?.decimals)) return null;
  const pool = { address, name: 'PumpSwap trigger', owner: address, adapter: 'pumpswap', quoteVault, tokenVault };
  return belongsToPool(tx, pool, true) ? { pool, decimals: token.uiTokenAmount.decimals } : null;
}

function alternateIdentity(account, address, mint) {
  if (account?.owner !== pump || account.data?.[1] !== 'base64') return null;
  const bytes = Buffer.from(account.data[0], 'base64');
  if (bytes.length !== 203 || !bytes.subarray(0, 8).equals(discriminator)) return null;
  // Pool account header + bump + index + creator precede the pair and LP mint.
  const [base, quote, baseVault, quoteVault] = [43, 75, 139, 171].map((offset) => base58(bytes.subarray(offset, offset + 32)));
  if (!mintPair(base, quote, mint)) return null;
  return { address, name: 'PumpSwap alternate', owner: address, adapter: 'pumpswap',
    quoteVault: base === quoteMint ? baseVault : quoteVault, tokenVault: base === mint ? baseVault : quoteVault };
}

export function materiality(attributes, seed, mint) {
  if (!attributes || attributes.tx_hash !== seed.tx_hash || attributes.kind !== 'remove' ||
      attributes.block_number !== seed.block_number || attributes.block_timestamp !== seed.block_timestamp ||
      attributes.volume_in_usd !== seed.volume_in_usd ||
      !mintPair(attributes.base_token_address, attributes.quote_token_address, mint)) {
    return { gap: 'CoinGecko refetch did not match the frozen withdrawal and pair.' };
  }
  const amounts = ['base_token_amount', 'quote_token_amount', 'base_token_price_in_usd', 'quote_token_price_in_usd'];
  if (amounts.some((field) => !/^\d+(\.\d+)?$/.test(attributes[field] ?? '') || Number(attributes[field]) <= 0)) {
    return { gap: 'CoinGecko did not supply both positive token amounts and USD prices.' };
  }
  const combinedUsd = Number(attributes.base_token_amount) * Number(attributes.base_token_price_in_usd) +
    Number(attributes.quote_token_amount) * Number(attributes.quote_token_price_in_usd);
  const reportedUsd = Number(seed.volume_in_usd);
  const gap = combinedUsd < Number(protocol.minimumUsd) || Math.abs(combinedUsd - reportedUsd) > 0.01 ?
    'CoinGecko amount × USD price inputs did not reconcile with reported materiality to one cent.' : null;
  return { amounts: Object.fromEntries(amounts.map((field) => [field, attributes[field]])), combinedUsd, gap };
}

export async function captureEvent(candidate, indexFeeds = feeds, supplement) {
  const { seed, list } = candidate;
  const start = Date.parse(seed.block_timestamp) / 1000;
  const cutoff = start + protocol.cutoffSeconds;
  const trigger = list.pools[0].address;
  const configuration = { version: 1, name: list.pools[0].name, mint: list.mint, tokenDecimals: 0, pools: [] };
  const evidence = { candidate, cutoff, capture: {
    config: configuration, provenance: 'historical', seed, responses: {},
  }, acquisitionGaps: [], requests: [] };
  const capture = evidence.capture;
  const deadline = Date.now() + budget.evidenceSecondsPerEvent * 1000;
  const endpoint = new URL(process.env.GREENTICK_RPC_URL || 'https://api.mainnet-beta.solana.com');
  if (endpoint.protocol !== 'https:') throw Error('Use an HTTPS finalized Solana RPC endpoint.');
  const credential = process.env.COINGECKO_API_KEY;
  if (!credential || /[\r\n]/.test(credential)) throw Error('Set COINGECKO_API_KEY in the environment.');

  async function call(key, projection) {
    if (Object.hasOwn(capture.responses, key)) return response(capture, key);
    if (evidence.requests.length >= budget.evidenceRequestsPerEvent || Date.now() >= deadline) {
      evidence.acquisitionGaps.push('Evidence request or time budget exhausted.');
      return null;
    }
    const isRpc = key.startsWith('[');
    const log = isRpc ? {method: JSON.parse(key)[0]} : {method: key.includes('liquidity_events') ? 'CoinGecko events' : 'CoinGecko trades'};
    evidence.requests.push(log);
    try {
      const init = { redirect: 'error', signal: AbortSignal.timeout(Math.max(1, Math.min(14000, deadline - Date.now()))) };
      if (isRpc) {
        const [method, ...params] = JSON.parse(key);
        Object.assign(init, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      } else {
        if (!key.startsWith(geckoRoot + '/')) throw Error('Unexpected CoinGecko source');
        init.headers = { 'x-cg-pro-api-key': credential };
      }
      const reply = await fetch(isRpc ? endpoint : key, init);
      log.http = reply.status;
      if (!reply.ok) { capture.responses[key] = { status: reply.status }; return null; }
      let body = await reply.json();
      if (isRpc) {
        log.rpcError = body.error?.code ?? null;
        body = { result: body.result ?? null };
      }
      if (projection) body = projection(body);
      capture.responses[key] = { body };
      return body;
    } catch {
      log.error = 'Timeout, transport failure or invalid response';
      capture.responses[key] = { status: 502 };
      return null;
    }
  }

  const rpc = async (key) => (await call(key))?.result;
  const eventUrl = `${geckoRoot}/pools/${trigger}/liquidity_events?kind=remove&per_page=50&volume_in_usd_greater_than=24999.99`;
  const index = indexFeeds.find((item) => item.trigger === trigger)?.pages[0];
  if (!index?.rows?.some((row) => row.sourceId === seed.sourceId)) throw Error('Materiality refetch must follow the captured page.');
  await call(eventUrl, ({ data }) => ({ data: Array.isArray(data) ? data.filter((row) => row.id === seed.sourceId) : [] }));
  const triggerTx = await rpc(rpcKeys.tx(seed.tx_hash));
  const identity = triggerIdentity(triggerTx, trigger, list.mint);
  if (!identity) {
    evidence.acquisitionGaps.push('Could not identify both historical trigger vaults from the finalized withdrawal instruction.');
    return evidence;
  }
  configuration.tokenDecimals = identity.decimals;
  configuration.pools.push(identity.pool);
  for (const pool of list.pools.slice(1)) {
    // Read only the immutable identity fields, excluding the LP reserve and all token balances.
    const key = JSON.stringify(['getAccountInfo', pool.address, { commitment: 'finalized', encoding: 'base64', dataSlice: { offset: 0, length: 203 } }]);
    const mapped = alternateIdentity((await rpc(key))?.value, pool.address, list.mint);
    if (mapped) configuration.pools.push(mapped);
    else evidence.acquisitionGaps.push(`No verified pool and vault identity for alternate ${pool.address}.`);
  }

  if (verifyTrigger(capture)) return evidence;
  const head = await rpc(rpcKeys.head);
  if (!Number.isSafeInteger(head) || !((await rpc(rpcKeys.blockTime(head))) > cutoff)) return evidence;

  if (supplement) {
    await supplement(evidence, call, head);
    return evidence;
  }
  for (const pool of configuration.pools) {
    for (const vault of [pool.quoteVault, pool.tokenVault]) {
      let before;
      for (let page = 0; page < 2; page++) {
        // Signature history supplies ordering only. Balances come from a joint write inside the window.
        const history = await rpc(rpcKeys.vault(vault, head, before));
        if (!Array.isArray(history) || !history.length || history.some((row) => row?.blockTime < start)) break;
        before = history.at(-1)?.signature;
        if (!before) break;
      }
    }
    const joint = jointWrite(capture, pool, start, cutoff, head);
    if (!joint.write) continue;
    const tx = await rpc(rpcKeys.tx(joint.write.signature));
    const reserve = balances(tx, pool, list.mint, identity.decimals, 'post');
    if (!reserve || BigInt(reserve.quote) < BigInt(protocol.minQuoteLamports) || BigInt(reserve.token) === 0n) continue;
    let cursor;
    for (let page = 0; page < 2; page++) {
      const trades = await call(tradeUrl(pool.address, start, cutoff, cursor), (body) => ({
        data: body.data, meta: { next_cursor: body.meta?.next_cursor },
      }));
      const assessed = assess(capture).pools.find(({pool: candidatePool}) => candidatePool === pool.address);
      if (assessed?.verdict === 'pass') break;
      if (!trades?.meta?.next_cursor || trades.meta.next_cursor === cursor) break;
      cursor = trades.meta.next_cursor;
    }
  }
  return evidence;
}

function independent(evidence) {
  const { capture, acquisitionGaps, candidate, supplemental } = evidence;
  const { seed, list } = candidate;
  const event = Object.entries(capture.responses).find(([key]) => key.includes('/liquidity_events?'))?.[1]
    .body?.data?.find((row) => row.id === seed.sourceId)?.attributes;
  const amountCheck = materiality(event, seed, list.mint);
  if (capture.config.pools.length === 0) {
    return { eligible: null, label: 'indeterminate', pools: [], gaps: acquisitionGaps, materiality: amountCheck };
  }
  const fullCapture = { ...capture, responses: { ...capture.responses, ...supplemental } };
  const assessed = assess(fullCapture);
  const start = Date.parse(seed.block_timestamp) / 1000;
  const head = response(capture, rpcKeys.head)?.result;
  const pools = assessed.pools.map((pool) => {
    const identity = capture.config.pools.find((item) => item.address === pool.pool);
    const joint = jointWrite(capture, identity, start, evidence.cutoff, head);
    let result = pool;
    // A finalized transaction can update both known vaults without invoking
    // PumpSwap. The policy requires both latest writes and their mint/owner
    // metadata to agree. Preserve the production verifier's verdict separately.
    if (pool.gap === 'Cutoff vault write transaction missing or mismatched.' && joint.write) {
      const { signature, slot, blockTime } = joint.write;
      const tx = response(capture, rpcKeys.tx(signature))?.result;
      const reserve = balances(tx, identity, list.mint, capture.config.tokenDecimals, 'post');
      if (tx?.transaction?.signatures?.[0] === signature && tx?.meta?.err === null &&
          tx.slot === slot && tx.blockTime === blockTime && reserve &&
          (BigInt(reserve.quote) < BigInt(protocol.minQuoteLamports) || BigInt(reserve.token) === 0n)) {
        const { gap, ...rest } = pool;
        result = { ...rest, verdict: 'fail', reserve: { signature, slot, blockTime, ...reserve },
          reason: 'Verified latest joint vault write left reserves below policy. The transaction did not invoke PumpSwap.' };
      }
    }
    const page = response(fullCapture, tradeUrl(identity.address, start, evidence.cutoff));
    if (!Array.isArray(page?.data)) return result;
    const qualified = page.data.find(({attributes: trade}) => {
      const time = Date.parse(trade?.block_timestamp) / 1000;
      return time > start && time <= evidence.cutoff && trade.block_number > seed.block_number &&
        trade.is_anomalous === false && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(trade.tx_hash) &&
        /^\d+(\.\d+)?$/.test(trade.volume_in_usd) && /[1-9]/.test(trade.volume_in_usd) &&
        mintPair(trade.from_token_address, trade.to_token_address, list.mint);
    });
    return { ...result, tradePage: { rawRows: page.data.length, cursorRemaining: page.meta?.next_cursor !== null,
      firstQualifying: qualified ? { id: qualified.id ?? null, ...qualified.attributes } : null } };
  });
  const gaps = [...new Set([...acquisitionGaps, ...pools.flatMap((pool) => pool.gap ? [pool.gap] : []),
    ...(!assessed.pools.length ? assessed.gaps : []), ...(amountCheck.gap ? [amountCheck.gap] : [])])];
  const eligible = amountCheck.gap ? null : assessed.eligible;
  let label = 'indeterminate';
  if (eligible && pools.length === candidate.list.pools.length) {
    if (pools.some((pool) => pool.verdict === 'pass')) label = 'confirmed_covered';
    else if (pools.every((pool) => pool.verdict === 'fail')) label = 'confirmed_breach';
  }
  return { eligible, label, pools, gaps, materiality: amountCheck };
}

async function acquire() {
  if (selection.blocked || selection.candidates.length !== budget.sampleSize) throw Error('Frozen discovery did not yield three candidates.');
  if (existsSync(evidenceFile)) throw Error('Evidence has already been captured.');
  const rows = [];
  for (const candidate of selection.candidates) rows.push(await captureEvent(candidate));
  writeFileSync(evidenceFile, gzipSync(JSON.stringify(rows, null, 2) + '\n'), { flag: 'wx' });
}

if (import.meta.main) {
if (process.argv.includes('--fetch')) await acquire();

const supplemental = existsSync(new URL('cutoff-trades.json', here)) ? read('cutoff-trades.json') : [];
const evidence = JSON.parse(gunzipSync(readFileSync(evidenceFile))).map((row, i) => {
  const extra = supplemental[i];
  if (extra && extra.signature !== row.candidate.seed.tx_hash) throw Error('Supplemental trade page identity changed.');
  return { ...row, supplemental: extra?.responses ?? {} };
});
const independentlyVerified = evidence.map(independent);
if (process.argv.includes('--freeze-labels')) save('labels.json', independentlyVerified);
const labels = read('labels.json');
if (evidence.length !== selection.candidates.length || evidence.length !== labels.length ||
    evidence.some((item, i) => JSON.stringify(item.candidate) !== JSON.stringify(selection.candidates[i]) ||
      JSON.stringify(independentlyVerified[i]) !== JSON.stringify(labels[i]))) throw Error('Captured evidence or frozen labels changed.');

const dir = mkdtempSync(join(tmpdir(), 'greentick-v2-'));
try {
  const rows = evidence.map((row, i) => {
    let observed = null;
    if (row.capture.config.pools.length === row.candidate.list.pools.length && labels[i].eligible) {
      const path = join(dir, `event-${i}.json`);
      writeFileSync(path, JSON.stringify({ ...row.capture, responses: { ...row.capture.responses, ...row.supplemental } }));
      observed = replay(path, join(dir, `event-${i}.sqlite`));
    }
    const { seed, list } = row.candidate;
    return { token: list.pools[0].name, pools: list.pools.map(({address}) => address),
      withdrawal: seed.block_timestamp, cutoff: new Date(row.cutoff * 1000).toISOString(), usd: seed.volume_in_usd,
      sourceId: seed.sourceId, signature: seed.tx_hash, materiality: labels[i].materiality,
      independent: labels[i], greentick: observed ? { verdict: observed.decision, reason: observed.reason } : null, requests: row.requests.length + Object.keys(row.supplemental).length };
  });
  console.log(JSON.stringify({ gate: rows.every(({independent}) => independent.eligible && independent.label !== 'indeterminate') ? 'pass' : 'blocked',
    protocolSha256,
    window: { from: protocol.from, untilExclusive: protocol.untilExclusive },
    control,
    discoveryCalls: selection.requests,
    sampledFeeds: feeds.reduce((counts, {status}) => ({ ...counts, [status]: (counts[status] ?? 0) + 1 }), {}),
    rows,
  }, null, 2));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
}
