import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const folder = new URL('./', import.meta.url);
const read = (file) => JSON.parse(readFileSync(new URL(file, folder), 'utf8'));
const save = (file, value) => writeFileSync(new URL(file, folder), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const verify = (file, expected) => {
  if (createHash('sha256').update(readFileSync(new URL(file, folder))).digest('hex') !== expected) throw Error('Frozen protocol changed.');
};
verify('protocol.json', 'e4bcd5db339f7120f1c2e062a7f49f8d8ef53bdd3a21b8542064a7dc6d1c0ada');
verify('protocol.md', '643879ea64dae40eccb9a0bc9881f7cd571c6699a0c10517211bca63413af045');
const protocol = read('protocol.json');
const control = readFileSync(new URL('irene-control.jsonl', folder), 'utf8').trim().split('\n').map(JSON.parse);
if (control.length !== 2 || !control.every((row) => row.httpStatus === '200' && row.knownControlMatch &&
    row.pagination.cursorRemaining === false) || control[0].serverVolumeFilter || !control[1].serverVolumeFilter) {
  throw Error('Authenticated IRENE control must pass before discovery.');
}

const { budget } = protocol;
const poolId = (id) => /^solana_[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id) ? id.slice(7) : null;
const address = (id) => typeof id === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id);
const epoch = (value) => typeof value === 'string' ? Date.parse(value) / 1000 : NaN;
const begin = epoch(protocol.from);
const end = epoch(protocol.untilExclusive);
const idOrder = (a, b) => a === b ? 0 : a < b ? -1 : 1;

function selectWatchlists(catalog) {
  const byMint = new Map();
  const exclusions = {};
  const addresses = new Set();
  for (const page of catalog) {
    for (const row of page.rows ?? []) {
      const quote = protocol.quoteMint;
      const mint = row.base === quote ? row.quote : row.quote === quote ? row.base : null;
      const reason = !address(row.address) || !address(row.base) || !address(row.quote) ||
          !Number.isSafeInteger(epoch(row.createdAt)) || row.base === row.quote ? 'invalid catalog row' :
        row.venue !== protocol.triggerVenue ? 'venue unsupported' :
        !mint ? 'no WSOL pair' :
        protocol.excludedMints.includes(mint) ? 'regression control mint' :
        epoch(row.createdAt) >= end ? 'created after window' :
        addresses.has(row.address) ? 'duplicate pool' : null;
      if (reason) { exclusions[reason] = (exclusions[reason] ?? 0) + 1; continue; }
      addresses.add(row.address);
      if (!byMint.has(mint)) byMint.set(mint, []);
      byMint.get(mint).push(row);
    }
  }
  const watchlists = [...byMint.entries()].slice(0, budget.triggerPools)
    .map(([mint, pools]) => ({ mint, pools: pools.slice(0, 2) }));
  return { watchlists, exclusions };
}

function reviewFeed(list, pages) {
  const eligible = new Map();
  const exclusions = {};
  let lastTime = Infinity;
  let lastSlot = Infinity;
  let ordered = true;
  let malformed = false;
  const effectiveStart = Math.max(begin, ...list.pools.map(({ createdAt }) => epoch(createdAt)));
  for (const page of pages) {
    for (const row of page.rows ?? []) {
      const time = epoch(row.block_timestamp);
      const slot = row.block_number;
      let reason = null;
      if (!Number.isSafeInteger(time) || !Number.isSafeInteger(slot) || slot <= 0 ||
          typeof row.tx_hash !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(row.tx_hash) ||
          row.kind !== 'remove' || typeof row.volume_in_usd !== 'string' || !/^\d{1,40}(?:\.\d+)?$/.test(row.volume_in_usd)) {
        malformed = true;
        reason = 'malformed withdrawal row';
      } else {
        if (time > lastTime || slot > lastSlot) ordered = false;
        lastTime = time;
        lastSlot = slot;
        if (time < effectiveStart || time >= end) reason = 'outside window';
        else if (BigInt(row.volume_in_usd.split('.')[0]) < BigInt(protocol.minimumUsd)) reason = 'under $25,000';
        else if (eligible.has(row.tx_hash)) {
          const first = eligible.get(row.tx_hash);
          malformed ||= first.block_number !== slot || first.block_timestamp !== row.block_timestamp ||
            first.volume_in_usd !== row.volume_in_usd || first.base_token_address !== row.base_token_address ||
            first.quote_token_address !== row.quote_token_address;
          reason = 'duplicate trigger and signature';
        }
      }
      if (reason) exclusions[reason] = (exclusions[reason] ?? 0) + 1;
      else eligible.set(row.tx_hash, row);
    }
  }
  const last = pages.at(-1);
  const complete = !malformed && !!last && !last.error && (last.more === false || (ordered && lastTime < effectiveStart));
  const candidates = [...eligible.values()].sort((a, b) => b.block_number - a.block_number || idOrder(a.tx_hash, b.tx_hash));
  const raw = pages.reduce((count, page) => count + (page.rows?.length ?? 0), 0);
  return { complete, status: last?.unsupported ? 'unsupported_response' :
    complete ? (raw === 0 ? 'empty' : 'complete') : 'incomplete',
  raw, candidates, exclusions };
}

async function discover(continuation = false) {
  const persist = (file, value) => save(prefix + file, value);
  const credential = process.env.COINGECKO_API_KEY;
  if (!credential || /[\r\n]/.test(credential)) throw Error('Set COINGECKO_API_KEY in the environment.');
  const deadline = Date.now() + budget.discoverySeconds * 1000;
  let requests = next ? 37 : continuation ? read("selection.json").requests : 0;

  async function request(path, params) {
    if (requests >= budget.discoveryRequests || Date.now() >= deadline) return { error: 'Discovery budget exhausted' };
    requests++;
    let response;
    try {
      response = await fetch(`https://pro-api.coingecko.com/api/v3/onchain/networks/solana${path}?${params}`, {
        redirect: 'error', signal: AbortSignal.timeout(Math.max(1, Math.min(8000, deadline - Date.now()))),
        headers: { 'x-cg-pro-api-key': credential },
      });
      if (!response.ok) {
        const body = response.status === 400 ? await response.json().catch(() => null) : null;
        const unsupported = /((pool|dex|venue).{0,40}(not supported|unsupported)|(not supported|unsupported).{0,40}(pool|dex|venue))/i
          .test(JSON.stringify(body));
        return { status: response.status, error: `HTTP ${response.status}`, unsupported };
      }
      return { status: response.status, body: await response.json() };
    } catch {
      return { status: response?.status ?? null, error: 'CoinGecko transport, timeout or invalid JSON' };
    }
  }

  const catalog = continuation ? read("catalog.json") : [];
  for (let page = 1; !continuation && page <= budget.catalogPages; page++) {
    const { body, status, error } = await request('/dexes/pumpswap/pools', new URLSearchParams({ page: String(page) }));
    if (!Array.isArray(body?.data)) { catalog.push({ page, status, error: error ?? 'Invalid pool catalog' }); break; }
    catalog.push({ page, status, rows: body.data.map((row) => ({
      sourceId: row?.id, address: row?.attributes?.address, name: row?.attributes?.name,
      createdAt: row?.attributes?.pool_created_at, venue: row?.relationships?.dex?.data?.id,
      base: poolId(row?.relationships?.base_token?.data?.id), quote: poolId(row?.relationships?.quote_token?.data?.id),
    })) });
    if (body.data.length === 0) break;
  }
  const { watchlists, exclusions } = selectWatchlists(catalog);
  const candidates = [];
  if (next) {
    const previous = [...read('feeds.json'), ...read('holdout/feeds.json')];
    const prior = previous.flatMap((feed,i) => {
      const list = watchlists[i];
      const review = reviewFeed(list,feed.pages);
      if (!review.complete || feed.trigger !== list.pools[0].address) throw Error('Prior feed incomplete.');
      return review.candidates.map(seed => ({list,seed}));
    });
    if (previous.length !== 31 || prior.length !== 7 || read('holdout/selection.json').requests !== 37 ||
        JSON.stringify(prior.slice(0,6)) !== JSON.stringify([...read('selection.json').candidates,...read('holdout/selection.json').candidates])) {
      throw Error('Prior sample boundary changed.');
    }
    candidates.push(prior[6]);
    watchlists.splice(0,previous.length);
  } else if (!continuation) {
    save('catalog.json', catalog);
    save('watchlists.json', watchlists);
  } else {
    const prior = read('feeds.json');
    if (JSON.stringify(watchlists) !== JSON.stringify(read('watchlists.json')) ||
        prior.length !== 15 || read('selection.json').requests !== 21 ||
        prior.some((f,i) => f.trigger !== watchlists[i].pools[0].address || !reviewFeed(watchlists[i], f.pages).complete) ||
        JSON.stringify(prior.flatMap((f,i) => reviewFeed(watchlists[i], f.pages).candidates.map(seed => ({list:watchlists[i],seed})))) !==
        JSON.stringify(read('selection.json').candidates)) throw Error('Frozen continuation boundary changed.');
    watchlists.splice(0, prior.length);
  }
  const feeds = [];
  let blocked = catalog.some((page) => page.error) ? 'Pool catalog retrieval incomplete.' : null;
  for (const list of watchlists) {
    if (blocked || candidates.length >= budget.sampleSize) break;
    const trigger = list.pools[0].address;
    const pages = [];
    const seen = new Set();
    let cursor;
    for (let i = 0; i < budget.eventPagesPerPool; i++) {
      const params = new URLSearchParams({ kind: 'remove', per_page: '50', volume_in_usd_greater_than: '24999.99' });
      if (cursor) params.set('cursor', cursor);
      const { body, status, error, unsupported } = await request(`/pools/${trigger}/liquidity_events`, params);
      if (!Array.isArray(body?.data) || body.data.length > 50 ||
          (body.meta?.next_cursor !== null && typeof body.meta?.next_cursor !== 'string')) {
        pages.push({ status, unsupported: unsupported ?? false, error: error ?? 'Invalid event page or cursor' });
        break;
      }
      cursor = body.meta.next_cursor;
      pages.push({ status, more: cursor !== null, rows: body.data.map((row) => {
        const { tx_hash, block_number, block_timestamp, kind, volume_in_usd, base_token_address, quote_token_address } = row?.attributes ?? {};
        return { sourceId: row?.id, tx_hash, block_number, block_timestamp, kind, volume_in_usd, base_token_address, quote_token_address };
      }) });
      const reviewed = reviewFeed(list, pages);
      if (reviewed.complete) break;
      if (cursor === null || seen.has(cursor)) { pages.push({ error: 'Repeated cursor or inconsistent event rows' }); break; }
      seen.add(cursor);
    }
    const reviewed = reviewFeed(list, pages);
    feeds.push({ trigger, pages, ...reviewed });
    if (reviewed.status === 'unsupported_response' && pages.length === 1) continue;
    if (!reviewed.complete) {
      blocked = `Cannot establish consecutive withdrawals at trigger ${trigger} within the retrieval budget.`;
      break;
    }
    for (const seed of reviewed.candidates.slice(0, budget.sampleSize - candidates.length)) candidates.push({ list, seed });
  }
  persist('feeds.json', feeds);
  persist('selection.json', { requests, exclusions, candidates, blocked: blocked ??
    (candidates.length < budget.sampleSize ? 'Frozen feeds exhausted without three material candidates.' : null) });
}

const next = process.argv.includes('--next');
const continuation = next || process.argv.includes('--continue');
const prefix = next ? 'next/' : continuation ? 'holdout/' : '';
if (process.argv.includes('--fetch')) await discover(continuation);
const selection = read(prefix + 'selection.json');
const feeds = read(prefix + 'feeds.json');
console.log(JSON.stringify({ control: control.map(({ httpStatus, serverVolumeFilter, rawRows, materialRows, postFilterRows, pagination, knownControlMatch }) =>
  ({ httpStatus, serverVolumeFilter, rawRows, materialRows, postFilterRows, pagination, knownControlMatch })),
  frozenWatchlists: read('watchlists.json').length,
  feeds: feeds.map(({ trigger, status, raw, candidates, pages, exclusions }) => ({
    trigger, status, raw, material: candidates.length, pages: pages.length, exclusions, cursorRemaining: pages.filter(p => typeof p.more === 'boolean').at(-1)?.more ?? null,
  })), ...selection }, null, 2));
