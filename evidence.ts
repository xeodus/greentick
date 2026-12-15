import { readFileSync } from 'node:fs';
import { identities, irene, watchlistOf } from './watch-config.ts';

export const WSOL = 'So11111111111111111111111111111111111111112';
export const rpcUrl = 'https://api.mainnet-beta.solana.com';
export const eventsEndpoint = (pool: string, cursor?: string) => {
  const query = new URLSearchParams({ kind: 'remove', per_page: '50' });
  if (cursor) query.set('cursor', cursor);
  return `https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools/${pool}/liquidity_events?${query}`;
};
export const watchlist = watchlistOf(irene);
export const eventsUrl = eventsEndpoint(watchlist.pools[0].address);
export const windowSeconds = 300;
const poolAccounts = identities(irene);
type PoolAccounts = typeof poolAccounts[number];
export type Signature = { signature: string; slot: number; blockTime: number };
type VaultHistory = {
  vault: string;
  closestBefore: Signature;
  closestAfter: Signature;
  window: (Signature & { err: unknown })[];
};
type Balance = { address: string; mint: string; owner: string; amount: string; decimals: number };
export type ChainPool = {
  transaction: Signature & {
    time: string;
    instruction?: { programId: string; accounts: string[] };
    logs: string[];
    pre: Balance[];
    post: Balance[];
  };
  history: VaultHistory[];
};
export type CoinGeckoCapture = {
  source: string;
  seed: {
    tx_hash: string;
    block_number: number;
    block_timestamp: string;
    kind: string;
    volume_in_usd: string;
  };
};
type ChainCapture = { source: string; cutoff: string; pump: ChainPool; meteora: ChainPool };
export type TradeRow = {
  pool: string;
  tx_hash: string;
  block_number: number;
  block_timestamp: string;
  volume_in_usd: string;
  from_token_address: string;
  to_token_address: string;
  is_anomalous: boolean;
};
type Fixture = {
  provenance: 'synthetic';
  kind: 'withdrawal' | 'recovery';
  coinGecko: CoinGeckoCapture | null;
  solana: ChainCapture;
  trades?: TradeRow[];
};

export type Event = Signature & { pool: string; volumeUsd: string };
export type Reserve = Signature & {
  quoteLamports: string;
  tokenUnits: string;
  orderedProof?: import('./cutoff.ts').OrderedProof;
  vaultProof?: { finalizedHead: { slot: number; blockTime: number }; vaults: { address: string; beforeWindow?: Signature; oldestChecked?: Signature }[] };
};
export type QuoteFailure = Signature & {
  policy: 'quote-floor-v2' | 'quote-floor-v2.1'; order?: import('./cutoff.ts').OrderedProof; quoteLamports: string; vault: string;
  finalizedHead: { slot: number; blockTime: number }; beforeWindow: Signature; laterTokenReference: Signature;
};
export type Pool = { quoteFailure?: QuoteFailure; address: string; name: string; reserve: Reserve | null; trades: Signature[]; tradeEvidence?: string };
export type Observation = {
  watchlist: typeof watchlist;
  provenance: 'historical' | 'synthetic' | 'live';
  kind: 'withdrawal' | 'recovery';
  cutoff: number | null;
  event: Event | null;
  reason: string | null;
  pools: Pool[];
};

function readJson<T>(path: string | URL): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export function at(value: unknown): number {
  return typeof value === 'string' ? Date.parse(value) / 1000 : NaN;
}

export function validReference(reference: Signature): boolean {
  return typeof reference?.signature === 'string' && reference.signature.length > 0 &&
    Number.isSafeInteger(reference.slot) && reference.slot > 0 && Number.isSafeInteger(reference.blockTime);
}

export function balances(rows: Balance[], accounts: PoolAccounts): { quote: string; token: string } | null {
  if (!Array.isArray(rows)) return null;
  const quote = rows.find((row) => row?.address === accounts.quoteVault);
  const token = rows.find((row) => row?.address === accounts.tokenVault);
  if (quote?.mint !== WSOL || quote.decimals !== 9 || quote.owner !== accounts.owner ||
      token?.mint !== accounts.mint || token.decimals !== accounts.tokenDecimals || token.owner !== accounts.owner ||
      typeof quote.amount !== 'string' || !/^\d{1,20}$/.test(quote.amount) ||
      typeof token.amount !== 'string' || !/^\d{1,20}$/.test(token.amount)) return null;
  return { quote: quote.amount, token: token.amount };
}

function matchesPool(transaction: ChainPool['transaction'], accounts: PoolAccounts, pool: string): boolean {
  const ix = transaction?.instruction;
  return validReference(transaction) && at(transaction.time) === transaction.blockTime &&
    ix?.programId === accounts.program && Array.isArray(ix.accounts) &&
    ix.accounts[accounts.poolIndex] === pool &&
    ix.accounts.includes(accounts.quoteVault) && ix.accounts.includes(accounts.tokenVault);
}

export function reserveAt(capture: ChainPool, accounts: PoolAccounts, pool: string, cutoff: number): Reserve | null {
  const transaction = capture?.transaction;
  const start = cutoff - windowSeconds;
  if (!matchesPool(transaction, accounts, pool) ||
      transaction.blockTime < start || transaction.blockTime > cutoff ||
      !Array.isArray(capture.history) || capture.history.length !== 2) return null;
  const amounts = balances(transaction.post, accounts);
  if (!amounts) return null;

  const complete = [accounts.quoteVault, accounts.tokenVault].every((vault) => {
    const history = capture.history.find((entry) => entry?.vault === vault);
    if (!history || !validReference(history.closestBefore) || !validReference(history.closestAfter) ||
        history.closestBefore.blockTime >= start || history.closestAfter.blockTime <= cutoff ||
        !Array.isArray(history.window) ||
        !history.window.every((item, index, rows) => validReference(item) && item.err !== undefined &&
          item.blockTime >= start && item.blockTime <= cutoff && (index === 0 || rows[index - 1].slot >= item.slot))) {
      return false;
    }
    const latestSuccess = history.window.find((entry) => entry.err === null);
    return latestSuccess?.signature === transaction.signature && latestSuccess.slot === transaction.slot &&
      latestSuccess.blockTime === transaction.blockTime;
  });
  if (!complete) return null;
  return { signature: transaction.signature, slot: transaction.slot, blockTime: transaction.blockTime,
    quoteLamports: amounts.quote, tokenUnits: amounts.token };
}

export function withdrawal(capture: CoinGeckoCapture | null, chainPool: ChainPool, accounts = poolAccounts[0]): Event | null {
  const seed = capture?.seed;
  const transaction = chainPool?.transaction;
  const pump = accounts.address;
  if (capture?.source !== eventsEndpoint(pump) || seed?.kind !== 'remove' ||
      typeof seed.volume_in_usd !== 'string' || !/^\d{1,40}(\.\d+)?$/.test(seed.volume_in_usd) ||
      !matchesPool(transaction, accounts, pump) ||
      !Array.isArray(transaction.logs) || !transaction.logs.includes('Program log: Instruction: Withdraw') ||
      seed.tx_hash !== transaction.signature || seed.block_number !== transaction.slot ||
      at(seed.block_timestamp) !== transaction.blockTime) return null;
  const before = balances(transaction.pre, accounts);
  const after = balances(transaction.post, accounts);
  if (!before || !after || BigInt(after.quote) >= BigInt(before.quote) || BigInt(after.token) >= BigInt(before.token)) return null;
  return { signature: transaction.signature, slot: transaction.slot, blockTime: transaction.blockTime,
    pool: pump, volumeUsd: seed.volume_in_usd };
}

export function tradeReferences(rows: TradeRow[], pool: string, mint = irene.mint): Signature[] {
  return rows.flatMap((row) => {
    if (!row || row.pool !== pool || row.is_anomalous !== false ||
        typeof row.volume_in_usd !== 'string' || !/^\d+(\.\d+)?$/.test(row.volume_in_usd) ||
        !/[1-9]/.test(row.volume_in_usd)) return [];
    const pair = [row.from_token_address, row.to_token_address];
    const trade = { signature: row.tx_hash, slot: row.block_number, blockTime: at(row.block_timestamp) };
    return pair.includes(WSOL) && pair.includes(mint) && validReference(trade) ? [trade] : [];
  }).sort((a, b) => b.slot - a.slot || (a.signature < b.signature ? -1 : Number(a.signature > b.signature)));
}

export function loadObservation(fixturePath?: string, replayCase = 'irene'): Observation {
  if (replayCase === 'pump') return loadPumpObservation();
  return buildObservation(fixturePath ? readJson<Fixture>(fixturePath) : null, Boolean(fixturePath));
}

export function buildObservation(fixture: Fixture|null, synthetic=true): Observation {
  const provenance = synthetic ? 'synthetic' : 'historical';
  const kind = fixture?.kind === 'recovery' ? 'recovery' : 'withdrawal';
  const coinGecko = synthetic ? fixture?.coinGecko : readJson<CoinGeckoCapture>(new URL('./gate-1-events.json', import.meta.url));
  const solana = synthetic ? fixture?.solana : readJson<ChainCapture>(new URL('./gate-1-rpc.json', import.meta.url));
  const cutoff = solana?.source === rpcUrl ? at(solana.cutoff) : NaN;
  const event = kind === 'withdrawal' && solana?.source === rpcUrl ? withdrawal(coinGecko ?? null, solana.pump) : null;
  const pools = watchlist.pools.map((pool, index) => ({
    ...pool,
    reserve: solana?.source === rpcUrl && Number.isSafeInteger(cutoff) ?
      reserveAt(solana[index === 0 ? 'pump' : 'meteora'], poolAccounts[index], pool.address, cutoff) : null,
    trades: tradeReferences(Array.isArray(fixture?.trades) ? fixture.trades : [], pool.address),
  }));
  let reason = null;
  if (synthetic && fixture?.provenance !== 'synthetic') reason = 'Fixture evidence must be labeled synthetic.';
  else if (kind === 'withdrawal' && !event) reason = 'CoinGecko withdrawal or matching finalized Solana evidence is missing or invalid.';
  else if (!Number.isSafeInteger(cutoff) || (event && cutoff !== event.blockTime + windowSeconds)) {
    reason = 'Reserve evidence is stale or the five-minute cutoff is invalid.';
  }
  return { watchlist, provenance, kind, cutoff: Number.isSafeInteger(cutoff) ? cutoff : null, event, pools, reason };
}

const pumpWatchlist = {
  name: 'PUMP | PumpSwap USDC and Raydium WSOL',
  mint: 'pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn',
  pools: [
    { address: '2uF4Xh61rDwxnG9woyxsVQP7zuA6kLFpb3NvnRQeoiSd', name: 'PumpSwap PUMP/USDC' },
    { address: '45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5', name: 'Raydium CLMM PUMP/WSOL' },
  ],
};
type PumpBalance = Omit<Balance, 'address' | 'owner'> & { vault: string };
type PumpReference = Omit<Signature, 'blockTime'> & { time: string; usd: string };
type PumpCapture = {
  provenance: string; trigger: string; alternate: string; cutoff: string;
  event: PumpReference & { before: PumpBalance[]; after: PumpBalance[] };
  trade: PumpReference & { fromMint: string; toMint: string; anomalous: boolean };
  reserves: PumpBalance[];
  histories: { vault: string; newerAnchor: string; newerAnchorSlot: number; newerAnchorTime: number;
    throughCutoff: VaultHistory['window'] }[];
};

function pumpBalance(rows: PumpBalance[], vault: string, mint: string, decimals: number): PumpBalance | undefined {
  return Array.isArray(rows) ? rows.find((row) => row?.vault === vault && row.mint === mint &&
    row.decimals === decimals && typeof row.amount === 'string' && /^\d{1,20}$/.test(row.amount)) : undefined;
}

function loadPumpObservation(): Observation {
  const saved = readJson<PumpCapture>(new URL('./gate-1-pump.json', import.meta.url));
  const [trigger, alternate] = pumpWatchlist.pools.map((pool) => ({ ...pool, reserve: null, trades: [] } as Pool));
  const observation: Observation = { watchlist: pumpWatchlist, provenance: 'historical', kind: 'withdrawal',
    cutoff: null, event: null, reason: 'PUMP withdrawal evidence is missing or invalid.', pools: [trigger, alternate] };
  if (saved?.provenance !== 'historical' || saved.trigger !== trigger.address || saved.alternate !== alternate.address) return observation;
  const { event, trade } = saved;
  const cutoff = at(saved.cutoff);
  const triggeredAt = at(event?.time);
  const withdrawal = { signature: event?.signature, slot: event?.slot, blockTime: triggeredAt };
  if (!validReference(withdrawal) || cutoff !== triggeredAt + windowSeconds ||
      typeof event.usd !== 'string' || !/^\d{1,40}(\.\d+)?$/.test(event.usd)) return observation;
  const decreases = [
    ['68Vdm7mQJ7RBxWioLVEUXbeTTpTtyiR1CL9vLRxmdr8t', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'],
    ['8TqK4PL3x7zWR2dNinr1LMi8Uf4vTRSFE2Ev1yYW9bhC', pumpWatchlist.mint],
  ].every(([vault, mint]) => {
    const pre = pumpBalance(event.before, vault, mint, 6);
    const post = pumpBalance(event.after, vault, mint, 6);
    return pre && post && BigInt(pre.amount) > BigInt(post.amount);
  });
  if (!decreases) return observation;
  observation.cutoff = cutoff;
  observation.event = { ...withdrawal, volumeUsd: event.usd, pool: trigger.address };
  observation.reason = null;

  const swap = { signature: trade?.signature, slot: trade?.slot, blockTime: at(trade?.time) };
  if (!validReference(swap) || swap.blockTime <= triggeredAt || swap.blockTime > cutoff ||
      swap.slot < withdrawal.slot || trade.anomalous !== false ||
      ![trade.fromMint, trade.toMint].includes(WSOL) || ![trade.fromMint, trade.toMint].includes(pumpWatchlist.mint) ||
      typeof trade.usd !== 'string' || !/^\d+(\.\d+)?$/.test(trade.usd) || !/[1-9]/.test(trade.usd)) return observation;
  const quote = pumpBalance(saved.reserves, 'A5VBGEV5ghKGSNFLpSy83ePE1BMpd2hZ8BHxFafNBNf6', WSOL, 9);
  const token = pumpBalance(saved.reserves, '48xDcrnnENiygxTXGu9KPAuew3xRkfyrfb5iU6BNFbQK', pumpWatchlist.mint, 6);
  if (!quote || !token || !Array.isArray(saved.histories) || saved.histories.length !== 2) return observation;
  const complete = [quote.vault, token.vault].every((vault) => {
    const history = saved.histories.find((item) => item?.vault === vault);
    if (!history || !validReference({ signature: history.newerAnchor, slot: history.newerAnchorSlot,
      blockTime: history.newerAnchorTime }) || history.newerAnchorTime <= cutoff ||
      !Array.isArray(history.throughCutoff) || !history.throughCutoff.every((entry, index, rows) =>
        validReference(entry) && entry.err !== undefined &&
        entry.slot <= (index === 0 ? history.newerAnchorSlot : rows[index - 1].slot) &&
        entry.blockTime <= (index === 0 ? history.newerAnchorTime : rows[index - 1].blockTime))) return false;
    const latest = history.throughCutoff.find((entry) => entry.blockTime <= cutoff && entry.err === null);
    return latest?.signature === swap.signature && latest.slot === swap.slot && latest.blockTime === swap.blockTime;
  });
  if (complete) {
    alternate.reserve = { ...swap, quoteLamports: quote.amount, tokenUnits: token.amount };
    alternate.trades = [swap];
    alternate.tradeEvidence = "Qualifying CoinGecko trade verified.";
  }
  return observation;
}
