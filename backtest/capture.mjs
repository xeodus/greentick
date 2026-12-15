import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const dir = new URL('./', import.meta.url);
export const read = (name) => JSON.parse(readFileSync(new URL(name, dir), 'utf8'));
export const digest = (name) => createHash('sha256').update(readFileSync(new URL(name, dir))).digest('hex');
export const write = (name, value) => writeFileSync(new URL(name, dir), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const exists = (name) => existsSync(new URL(name, dir));
export const protocol = read('protocol.json');
const anchor = 'https://pro-api.coingecko.com/api/v3/onchain/networks/solana';
const from = Date.parse(protocol.window.from) / 1000;
const until = Date.parse(protocol.window.untilExclusive) / 1000;
export const seconds = (value) => typeof value === 'string' ? Date.parse(value) / 1000 : NaN;
export const signature = (value) => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value);

export async function get(url, rpc) {
  // Keep request credentials and raw transport errors out of captures and logs.
  let response;
  try {
    response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(18000), ...rpc });
  } catch (error) {
    return { error: error?.name === 'TimeoutError' ? 'Timed out' : 'Transport unavailable' };
  }
  if (!response.ok) return { error: `HTTP ${response.status}` };
  try {
    return { body: await response.json() };
  } catch {
    return { error: 'Invalid JSON body' };
  }
}

export const gecko = (path) => {
  const key = process.env.COINGECKO_API_KEY;
  if (!key || /[\r\n]/.test(key)) throw new Error('Set COINGECKO_API_KEY in the environment.');
  return get(anchor + path, { headers: { 'x-cg-pro-api-key': key } });
};

export function scope(catalog) {
  const poolAddress = (id) => typeof id === 'string' && id.startsWith('solana_') ? id.slice(7) : null;
  return protocol.tokens.map(({ symbol, mint }) => {
    const source = `/tokens/${mint}/pools?page=1`;
    const snapshot = catalog.find((item) => item.symbol === symbol);
    const pools = [];
    for (const row of snapshot?.pools ?? []) {
      if (row.address && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(row.address) &&
          row.venue === protocol.triggerVenue && Number.isFinite(seconds(row.createdAt)) &&
          seconds(row.createdAt) < until &&
          [poolAddress(row.base), poolAddress(row.quote)].sort().join('/') === [mint, protocol.quoteMint].sort().join('/') &&
          !pools.some((pool) => pool.address === row.address)) pools.push({ address: row.address, createdAt: row.createdAt });
      if (pools.length === 2) break;
    }
    return { symbol, mint, source: anchor + source, pools, error: snapshot?.error ?? null };
  });
}

export function enumerate(watchlists, captures) {
  const groups = watchlists.map((list) => {
    const trigger = list.pools[0]?.address ?? null;
    const pages = captures.find((entry) => entry.symbol === list.symbol)?.pages ?? [];
    const start = Math.max(from, ...list.pools.map((p) => seconds(p.createdAt)));
    const rows = [];
    const excluded = [];
    const unique = new Map();
    let ordered = true;
    let invalid = false;
    let lastTime = Infinity;
    let lastSlot = Infinity;
    for (const [pageIndex, page] of pages.entries()) {
      if (page.error) continue;
      for (const seed of page.rows) {
        const { tx_hash: id, block_number: slot, block_timestamp: time, volume_in_usd: usd } = seed;
        const timestamp = seconds(time);
        let reason = null;
        if (!signature(id) || !Number.isSafeInteger(slot) || slot <= 0 || !Number.isSafeInteger(timestamp) ||
            typeof usd !== 'string' || !/^\d{1,40}(\.\d+)?$/.test(usd) || seed.kind !== 'remove') {
          invalid = true;
          reason = 'invalid provider row';
        } else {
          if (timestamp > lastTime || slot > lastSlot) ordered = false;
          lastTime = timestamp;
          lastSlot = slot;
          if (timestamp < start || timestamp >= until) reason = 'outside window or before watchlist existed';
          else if (BigInt(usd.split('.')[0]) < BigInt(protocol.minimumUsd)) reason = 'below materiality';
          else if (unique.has(id)) {
            const first = unique.get(id);
            if (first.block_number !== slot || first.block_timestamp !== time || first.volume_in_usd !== usd) invalid = true;
            reason = 'duplicate trigger and signature (first row retained)';
          }
        }
        if (reason) excluded.push({ signature: id ?? null, slot: slot ?? null, time: time ?? null, usd: usd ?? null, reason, page: pageIndex + 1 });
        else {
          unique.set(id, seed);
          rows.push({ symbol: list.symbol, trigger, seed, page: pageIndex + 1 });
        }
      }
    }
    rows.sort((a, b) => b.seed.block_number - a.seed.block_number);
    const last = pages.at(-1);
    const complete = !list.error && (!trigger || (!!pages.length && !invalid && !last.error &&
      (last.nextCursor === false || (ordered && lastTime < start))));
    return { symbol: list.symbol, trigger, pages: pages.length, complete, ordered, invalid, excluded, rows,
      cursorRemaining: last?.nextCursor ?? null, error: list.error ?? last?.error ?? null };
  });

  const candidates = [];
  for (let index = 0; candidates.length < protocol.budget.maxEvents; index++) {
    const wave = groups.flatMap((group) => group.rows[index] ? [group.rows[index]] : []);
    if (!wave.length) break;
    candidates.push(...wave.slice(0, protocol.budget.maxEvents - candidates.length));
  }
  return { groups, candidates, complete: groups.every((group) => group.complete) };
}

async function captureCohort() {
  let catalog;
  if (exists('pool-catalog.json')) catalog = read('pool-catalog.json');
  else {
    catalog = [];
    for (const { symbol, mint } of protocol.tokens) {
      const { body, error } = await gecko(`/tokens/${mint}/pools?page=1`);
      catalog.push({ symbol, error: error ?? (Array.isArray(body?.data) ? null : 'Invalid catalog'),
        pools: (Array.isArray(body?.data) ? body.data : []).map((row) => ({
          address: row?.attributes?.address, createdAt: row?.attributes?.pool_created_at,
          venue: row?.relationships?.dex?.data?.id, base: row?.relationships?.base_token?.data?.id,
          quote: row?.relationships?.quote_token?.data?.id,
        })) });
    }
    write('pool-catalog.json', catalog);
  }
  if (!exists('watchlists.json')) write('watchlists.json', scope(catalog));
  const watchlists = read('watchlists.json');
  if (!exists('discovery.json')) {
    const captures = [];
    for (const list of watchlists) {
      const pages = [];
      const pool = list.pools[0]?.address;
      if (!pool) continue;
      let cursor;
      const seen = new Set();
      for (let i = 0; i < protocol.budget.withdrawalPagesPerTrigger; i++) {
        const query = new URLSearchParams({ kind: 'remove', per_page: '50', volume_in_usd_greater_than: '24999.99' });
        if (cursor) query.set('cursor', cursor);
        const { body, error } = await gecko(`/pools/${pool}/liquidity_events?${query}`);
        if (error || !Array.isArray(body?.data) || body.data.length > 50 ||
            (body.meta?.next_cursor !== null && typeof body.meta?.next_cursor !== 'string')) {
          pages.push({ error: error ?? 'Invalid event page or cursor' });
          break;
        }
        cursor = body.meta.next_cursor;
        const rows = body.data.map((row) => {
          const { id, attributes } = row ?? {};
          const { tx_hash, block_number, block_timestamp, kind, volume_in_usd, base_token_address, quote_token_address } = attributes ?? {};
          return { sourceId: id, tx_hash, block_number, block_timestamp, kind, volume_in_usd, base_token_address, quote_token_address };
        });
        pages.push({ nextCursor: cursor !== null, rows });
        if (cursor === null) break;
        if (seen.has(cursor)) { pages.push({ error: 'Repeated event cursor' }); break; }
        seen.add(cursor);
        const interim = enumerate([list], [{ symbol: list.symbol, pages }]);
        if (interim.complete) break;
      }
      captures.push({ symbol: list.symbol, pages });
    }
    write('discovery.json', captures);
  }
  const result = enumerate(watchlists, read('discovery.json'));
  console.log(JSON.stringify({ watchlists: watchlists.map(({symbol, pools, error}) => ({symbol, pools: pools.map((p) => p.address), error})),
    groups: result.groups.map(({ rows, excluded, ...group }) => ({ ...group, candidates: rows.length, excluded: excluded.length })),
    first: result.candidates.slice(0, protocol.budget.pilotCandidates) }, null, 2));
}

if (import.meta.main) await captureCohort();
