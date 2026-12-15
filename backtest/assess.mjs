// Label the captured sources using the frozen rules. This module has no GreenTick
// evidence-normalization, policy, or replay imports.
import { protocol, seconds, signature } from './capture.mjs';

const program = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const decimal = /^\d{1,40}(?:\.\d+)?$/;
const rpcKey = (method, ...params) => JSON.stringify([method, ...params]);
const finalized = { commitment: 'finalized' };
export const rpcKeys = {
  head: rpcKey('getSlot', finalized),
  blockTime: (slot) => rpcKey('getBlockTime', slot),
  tx: (id) => rpcKey('getTransaction', id, { ...finalized, encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }),
  vault: (id, head, before) => rpcKey('getSignaturesForAddress', id, { ...finalized, limit: 1000, minContextSlot: head,
    ...(before ? { before } : {}) }),
};
export const tradeUrl = (pool, start, cutoff, cursor) => {
  const params = new URLSearchParams({ from: String(start), to: String(cutoff), per_page: '300' });
  if (cursor) params.set('cursor', cursor);
  return `https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools/${pool}/trades/range?${params}`;
};

export function withdrawalDiscriminator(data) {
  if (typeof data !== 'string' || data.length > 1500 || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(data)) return false;
  let n = 0n;
  for (const digit of data) n = n * 58n + BigInt(alphabet.indexOf(digit));
  const hex = n.toString(16);
  // Pump's published IDL lists [183,18,70,156,148,109,161,34].
  return data[0] !== '1' && hex.padStart(hex.length + hex.length % 2, '0').startsWith('b712469c946da122');
}

export function balances(tx, pool, mint, tokenDecimals, phase) {
  const keys = tx?.transaction?.message?.accountKeys;
  const entries = tx?.meta?.[`${phase}TokenBalances`];
  if (!Array.isArray(keys) || !Array.isArray(entries)) return null;
  const vault = (address, expectedMint, decimals) => {
    const rows = entries.filter((row) => keys[row?.accountIndex]?.pubkey === address);
    const row = rows[0];
    const units = row?.uiTokenAmount?.amount;
    return rows.length === 1 && row.owner === pool.owner && row.mint === expectedMint &&
      row.uiTokenAmount.decimals === decimals && typeof units === 'string' && /^\d{1,20}$/.test(units) ? units : null;
  };
  const quote = vault(pool.quoteVault, protocol.quoteMint, 9);
  const token = vault(pool.tokenVault, mint, tokenDecimals);
  return quote !== null && token !== null ? { quote, token } : null;
}

export function belongsToPool(tx, pool, withdrawal = false) {
  const outer = tx?.transaction?.message?.instructions;
  const inner = tx?.meta?.innerInstructions;
  if (!Array.isArray(outer) || (inner != null && !Array.isArray(inner))) return false;
  const instructions = [...outer, ...((inner ?? []).flatMap((group) =>
    Array.isArray(group?.instructions) ? group.instructions : []))];
  return instructions.some((ix) =>
    Array.isArray(ix?.accounts) && ix.programId === (pool.adapter === 'meteora-damm-v2' ? 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG' : program) &&
    ix.accounts?.[pool.adapter === 'meteora-damm-v2' ? 1 : 0] === pool.address &&
    ix.accounts.includes(pool.quoteVault) && ix.accounts.includes(pool.tokenVault) &&
    (!withdrawal || withdrawalDiscriminator(ix.data)));
}

export function response(capture, key) {
  const saved = capture.responses[key];
  return saved && (saved.status ?? 200) === 200 ? saved.body : null;
}
const result = (capture, key) => response(capture, key)?.result;
const finalizedTx = (tx, id, slot, time) => tx?.transaction?.signatures?.[0] === id &&
  tx.meta?.err === null && tx.slot === slot && tx.blockTime === time;
const pair = (base, quote, mint) => [base, quote].sort().join('/') === [mint, protocol.quoteMint].sort().join('/');

export function verifyTrigger(capture) {
  const { config, seed } = capture;
  const start = seconds(seed.block_timestamp);
  const trigger = config.pools[0];
  const tx = result(capture, rpcKeys.tx(seed.tx_hash));
  if (!signature(seed.tx_hash) || !Number.isSafeInteger(start) || seed.kind !== 'remove' ||
      typeof seed.volume_in_usd !== 'string' || !decimal.test(seed.volume_in_usd) ||
      BigInt(seed.volume_in_usd.split('.')[0]) < BigInt(protocol.minimumUsd) ||
      ((seed.base_token_address || seed.quote_token_address) &&
       !pair(seed.base_token_address, seed.quote_token_address, config.mint))) {
    return 'Invalid removal identity, pair or materiality.';
  }
  if (!finalizedTx(tx, seed.tx_hash, seed.block_number, start)) return 'Finalized trigger transaction missing or inconsistent.';
  if (!belongsToPool(tx, trigger, true)) return 'Verified trigger withdrawal instruction or vault mapping unavailable.';
  const pre = balances(tx, trigger, config.mint, config.tokenDecimals, 'pre');
  const post = balances(tx, trigger, config.mint, config.tokenDecimals, 'post');
  if (!pre || !post) return 'Trigger vault mint, owner or balance metadata incomplete.';
  if (BigInt(post.quote) >= BigInt(pre.quote) || BigInt(post.token) >= BigInt(pre.token)) {
    return 'Trigger transaction did not prove both vault balances decreased.';
  }
  return null;
}

export function jointWrite(capture, pool, start, cutoff, head) {
  const latest = [];
  const references = [];
  for (const vault of [pool.quoteVault, pool.tokenVault]) {
    const rows = [];
    let before;
    for (let i = 0; i < protocol.budget.vaultPagesPerVault; i++) {
      const key = rpcKeys.vault(vault, head, before);
      references.push(key);
      const page = result(capture, key);
      if (!Array.isArray(page) || !page.length || page.length > 1000) break;
      rows.push(...page);
      if (page.some((row) => row?.blockTime < start)) break;
      before = page.at(-1)?.signature;
      if (!signature(before)) return { reason: 'Missing vault-history pagination anchor.', references };
    }
    const seen = new Set();
    if (!rows.every((row, i) => {
      if (!signature(row?.signature) || seen.has(row.signature) || row.confirmationStatus !== 'finalized' ||
          !Object.hasOwn(row, 'err') || !Number.isSafeInteger(row.blockTime) || !Number.isSafeInteger(row.slot) ||
          (i > 0 && (rows[i-1].slot < row.slot || rows[i-1].blockTime < row.blockTime))) return false;
      seen.add(row.signature);
      return true;
    })) return { reason: 'Finalized vault history is inconsistent.', references };
    if (!rows.some((row) => row.blockTime < start)) {
      return { reason: `Finalized history for ${vault} did not reach before the withdrawal.`, references };
    }
    const writes = rows.filter((row) => row.err === null && row.blockTime >= start && row.blockTime <= cutoff);
    if (!writes.length || writes[0].slot === writes[1]?.slot) {
      return { reason: `No unambiguous successful vault write for ${vault} in the window.`, references };
    }
    latest.push(writes[0]);
  }
  if (latest[0].signature !== latest[1].signature || latest[0].slot !== latest[1].slot ||
      latest[0].blockTime !== latest[1].blockTime) return { reason: 'Vaults do not share the latest successful write.', references };
  return { write: latest[0], references };
}

export function assess(capture) {
  const { config, seed } = capture;
  const start = seconds(seed.block_timestamp);
  const cutoff = start + protocol.cutoffSeconds;
  const gap = verifyTrigger(capture);
  if (gap) return { eligible: null, label: 'indeterminate', gaps: [gap], pools: [] };
  const head = result(capture, rpcKeys.head);
  if (!Number.isSafeInteger(head) || head < seed.block_number || !Number.isSafeInteger(result(capture, rpcKeys.blockTime(head))) ||
      result(capture, rpcKeys.blockTime(head)) <= cutoff) {
    return { eligible: true, label: 'indeterminate', gaps: ['No finalized chain checkpoint strictly after the cutoff.'], pools: [] };
  }
  let tradeRequests = 0;
  const pools = config.pools.map((pool) => {
    const joint = jointWrite(capture, pool, start, cutoff, head);
    const base = { pool: pool.address, histories: joint.references };
    const unknown = (gap) => ({ ...base, verdict: 'unknown', gap });
    if (!joint.write) return unknown(joint.reason);
    const { signature: id, slot, blockTime } = joint.write;
    if (slot < seed.block_number || (slot === seed.block_number && blockTime !== start)) return unknown('Vault write conflicts with withdrawal order.');
    const tx = result(capture, rpcKeys.tx(id));
    if (!finalizedTx(tx, id, slot, blockTime) || !belongsToPool(tx, pool)) return unknown('Cutoff vault write transaction missing or mismatched.');
    const observed = balances(tx, pool, config.mint, config.tokenDecimals, 'post');
    if (!observed) return unknown('Missing cutoff reserve balances or wrong mint or vault owner.');
    Object.assign(base, { reserve: { signature: id, slot, blockTime, ...observed } });
    if (BigInt(observed.quote) < BigInt(protocol.minQuoteLamports) || BigInt(observed.token) === 0n) {
      return { ...base, verdict: 'fail', reason: 'Reserve floor failed.' };
    }
    let cursor;
    const visited = new Set();
    while (tradeRequests < protocol.budget.coinGeckoTradeCallsPerEvent) {
      tradeRequests++;
      const page = response(capture, tradeUrl(pool.address, start, cutoff, cursor));
      if (!Array.isArray(page?.data) || page.data.length > 300) return unknown('CoinGecko range trade page missing or invalid.');
      let trade;
      for (const row of page.data) {
        const attributes = row?.attributes;
        const time = seconds(attributes?.block_timestamp);
        const usd = attributes?.volume_in_usd;
        if (!Number.isSafeInteger(time) || !Number.isSafeInteger(attributes?.block_number) ||
            !signature(attributes.tx_hash) || typeof usd !== 'string' || !decimal.test(usd) ||
            typeof attributes.is_anomalous !== 'boolean') return unknown('Malformed trade row prevents a cutoff decision.');
        if (time > start && time <= cutoff && pair(attributes.from_token_address, attributes.to_token_address, config.mint) &&
            attributes.is_anomalous === false && /[1-9]/.test(usd)) {
          if (attributes.block_number <= seed.block_number) return unknown('Trade conflicts with finalized withdrawal order.');
          trade ??= attributes;
        }
      }
      if (trade) return { ...base, verdict: 'pass', trade: trade.tx_hash };
      cursor = page.meta?.next_cursor;
      if (cursor === null) return { ...base, verdict: 'fail', reason: 'Exhausted interval without a qualifying trade.' };
      if (!cursor || typeof cursor !== 'string' || visited.has(cursor)) return unknown('Trade pagination cannot prove absence.');
      visited.add(cursor);
    }
    return unknown('Trade budget exhausted before proving absence.');
  });
  const label = pools.some((pool) => pool.verdict === 'pass') ? 'confirmed_covered' :
    pools.length > 0 && pools.every((pool) => pool.verdict === 'fail') ? 'confirmed_breach' : 'indeterminate';
  return { eligible: true, label, gaps: pools.flatMap((pool) => pool.gap ? [pool.gap] : []), pools };
}
