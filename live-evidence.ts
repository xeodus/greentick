import { createHash } from 'node:crypto';
import {
  at, eventsEndpoint, reserveAt, rpcUrl, tradeReferences, validReference, withdrawal,
  windowSeconds, type ChainPool, type CoinGeckoCapture, type Observation, type Signature, type TradeRow,
} from './evidence.ts';

import { identities, irene, watchlistOf, type WatchConfig } from './watch-config.ts';
import { materialUsd, quoteFloor } from './policy.ts';

export type Seed = CoinGeckoCapture['seed'];
export type Request = (url: string, init?: RequestInit) => Promise<Response>;
const base = 'https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools';
const finalized = { commitment: 'finalized' };
const pageLimit = 1000;
const base58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const withdrawDiscriminator = createHash('sha256').update('global:withdraw').digest().subarray(0, 8);

function isWithdrawal(data: unknown) {
  if (typeof data !== 'string' || data.length > 1500 || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(data)) return false;
  let value = 0n;
  for (const character of data) value = value * 58n + BigInt(base58.indexOf(character));
  const hex = value.toString(16);
  const bytes = Buffer.concat([Buffer.alloc(data.match(/^1*/)?.[0].length ?? 0),
    Buffer.from(hex.padStart(hex.length + hex.length % 2, '0'), 'hex')]);
  return bytes.subarray(0, 8).equals(withdrawDiscriminator);
}

export function provider(request: Request, key: string, config = irene, rpc = rpcUrl) {
  async function json(url: string, label: string, init: RequestInit) {
    let response: Response;
    try {
      response = await request(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) });
    } catch {
      throw new Error(`${label} request failed or timed out.`);
    }
    if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}.`);
    try {
      return await response.json();
    } catch {
      throw new Error(`${label} returned invalid JSON.`);
    }
  }
  return {
    events: (cursor?: string) => json(eventsEndpoint(config.pools[0].address, cursor), 'CoinGecko withdrawal scan', { headers: { 'x-cg-pro-api-key': key } }),
    trades: (pool: string, from: number, to: number) =>
      json(`${base}/${pool}/trades/range?from=${from}&to=${to}&per_page=300`,
        'CoinGecko trade history', { headers: { 'x-cg-pro-api-key': key } }),
    async rpc(method: string, params: unknown[]) {
      const body = await json(rpc, `Solana ${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (body?.result == null || body.error) throw new Error(`Solana ${method} result unavailable.`);
      return body.result;
    },
  };
}

type Provider = ReturnType<typeof provider>;
type History = ChainPool['history'][number]['window'][number];

export function materialSeeds(body: any) {
  if (!Array.isArray(body?.data) || body.data.length > 50 ||
      (body.meta?.next_cursor !== null && typeof body.meta?.next_cursor !== 'string')) {
    throw new Error('CoinGecko withdrawal page has invalid rows or pagination metadata.');
  }
  const seeds: Seed[] = [];
  for (const row of body.data) {
    const seed = row?.attributes;
    if (seed?.kind !== 'remove' || typeof seed.volume_in_usd !== 'string' ||
        !/^\d{1,40}(\.\d+)?$/.test(seed.volume_in_usd) ||
        !validReference({ signature: seed.tx_hash, slot: seed.block_number, blockTime: at(seed.block_timestamp) }) ||
        !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(seed.tx_hash)) {
      throw new Error('CoinGecko withdrawal page contains an invalid removal.');
    }
    if (BigInt(seed.volume_in_usd.split('.')[0]) >= materialUsd) seeds.push(seed);
  }
  return { seeds, cursor: body.meta.next_cursor as string | null, truncated: body.meta.next_cursor !== null };
}

async function transaction(api: Provider, signature: string, account: ReturnType<typeof identities>[number], trigger = false): Promise<ChainPool['transaction']> {
  const tx = await api.rpc('getTransaction', [signature,
    { ...finalized, encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]);
  const message = tx?.transaction?.message;
  const reference = { signature, slot: tx?.slot, blockTime: tx?.blockTime };
  if (!validReference(reference) || tx?.meta?.err !== null || tx.transaction?.signatures?.[0] !== signature ||
      !Array.isArray(message?.accountKeys) || !Array.isArray(message?.instructions)) {
    throw new Error('Finalized Solana transaction does not match the requested evidence.');
  }
  const vaults: string[] = [account.quoteVault, account.tokenVault];
  const instructions = [...message.instructions, ...(Array.isArray(tx.meta.innerInstructions) ?
    tx.meta.innerInstructions.flatMap((group: any) => Array.isArray(group?.instructions) ? group.instructions : []) : [])];
  const instruction = instructions.find((ix) => ix?.programId === account.program && Array.isArray(ix.accounts) &&
    ix.accounts[account.poolIndex] === account.address &&
    vaults.every((vault) => ix.accounts.includes(vault)) && (!trigger || isWithdrawal(ix.data)));
  if (!instruction) throw new Error('Finalized transaction lacks the expected pool instruction and vaults.');
  function balances(rows: any) {
    return (Array.isArray(rows) ? rows : []).flatMap((row: any) => {
      const address = message.accountKeys[row?.accountIndex]?.pubkey;
      return vaults.includes(address) ? [{ address, mint: row.mint, owner: row.owner,
        amount: row.uiTokenAmount?.amount, decimals: row.uiTokenAmount?.decimals }] : [];
    });
  }
  return { ...reference, time: new Date(reference.blockTime * 1000).toISOString(),
    instruction: { programId: instruction.programId, accounts: instruction.accounts },
    logs: Array.isArray(tx.meta.logMessages) ? tx.meta.logMessages : [],
    pre: balances(tx.meta.preTokenBalances), post: balances(tx.meta.postTokenBalances) };
}

async function vaultHistory(api: Provider, vault: string, start: number, cutoff: number, head: Signature['slot'],
  headTime: number): Promise<ChainPool['history'][number]> {
  const rows = await api.rpc('getSignaturesForAddress', [vault, { ...finalized, limit: pageLimit, minContextSlot: head }]);
  if (!Array.isArray(rows) || rows.length > pageLimit || !rows.every((row, index) =>
    validReference(row) && row.confirmationStatus === 'finalized' && Object.hasOwn(row, 'err') &&
    (!index || (rows[index - 1].slot >= row.slot && rows[index - 1].blockTime >= row.blockTime)))) {
    throw new Error('Finalized vault history is malformed or unordered.');
  }
  const closestBefore = rows.find((row) => row.blockTime < start);
  if (!closestBefore) throw new Error('Bounded vault history does not reach below the withdrawal window.');
  const window = rows.filter((row: History) => row.blockTime >= start && row.blockTime <= cutoff);
  // The finalized head was read before this history request. minContextSlot prevents a stale node from serving it.
  return { vault, closestBefore, closestAfter: { signature: 'finalized-head', slot: head, blockTime: headTime }, window };
}

export async function investigate(api: Provider, seed: Seed, provenance: Observation['provenance'], config: WatchConfig = irene) {
  return verify(api, at(seed.block_timestamp) + windowSeconds, provenance, config, seed);
}

export async function verify(api: Provider, cutoff: number, provenance: Observation['provenance'],
  config: WatchConfig, seed?: Seed) {
  const start = cutoff - windowSeconds;
  const accounts = identities(config);
  const watchlist = watchlistOf(config);
  const observation: Observation = { provenance, watchlist, kind: seed ? 'withdrawal' : 'recovery', cutoff, event: null,
    pools: watchlist.pools.map((pool) => ({ ...pool, reserve: null, trades: [] })), reason: null };
  try {
    const trigger = seed ? await transaction(api, seed.tx_hash, accounts[0], true) : null;
    if (seed && trigger) {
      observation.event = withdrawal({ source: eventsEndpoint(accounts[0].address), seed }, { transaction: trigger, history: [] }, accounts[0]);
      if (!observation.event) throw new Error('CoinGecko removal and finalized Solana withdrawal do not match.');
    }
    const head = await api.rpc('getSlot', [finalized]);
    if (!Number.isSafeInteger(head) || head < (seed?.block_number ?? 1)) throw new Error('Finalized Solana head is invalid.');
    const headTime = await api.rpc('getBlockTime', [head]);
    if (!Number.isSafeInteger(headTime) || headTime <= cutoff) {
      throw new Error('Finalized Solana head has not passed the decision cutoff.');
    }

    for (const [index, pool] of observation.pools.entries()) {
      const { quoteVault, tokenVault } = accounts[index];
      const history = [];
      for (const vault of [quoteVault, tokenVault]) {
        history.push(await vaultHistory(api, vault, start, cutoff, head, headTime));
      }
      const [quote, token] = history.map(({ window }) => window.filter((row) => row.err === null));
      if (!quote[0] || quote[0].signature !== token[0]?.signature ||
          quote[0].slot === quote[1]?.slot || token[0].slot === token[1]?.slot) {
        throw new Error(`${pool.name} lacks an unambiguous joint vault observation at the cutoff.`);
      }
      const observed = trigger && quote[0].signature === trigger.signature ? trigger : await transaction(api, quote[0].signature, accounts[index]);
      const reserve = reserveAt({ transaction: observed, history }, accounts[index], pool.address, cutoff);
      if (!reserve) throw new Error(`${pool.name} reserves could not be verified at the cutoff.`);
      pool.reserve = { ...reserve, vaultProof: { finalizedHead: { slot: head, blockTime: headTime },
        vaults: history.map(({ vault, closestBefore }) => ({ address: vault, beforeWindow: closestBefore })) } };
      if (BigInt(reserve.quoteLamports) < quoteFloor || BigInt(reserve.tokenUnits) === 0n) {
        pool.tradeEvidence = 'Trade check unnecessary because reserves failed policy.';
        continue;
      }
      const body = await api.trades(pool.address, start, cutoff);
      if (!Array.isArray(body?.data) || body.data.length > 300) throw new Error('CoinGecko trade history is invalid.');
      pool.trades = tradeReferences(body.data.map((row: { attributes?: TradeRow }) =>
        ({ ...row?.attributes, pool: pool.address })), pool.address, config.mint);
      pool.tradeEvidence = pool.trades.some((trade) => trade.blockTime > start && trade.blockTime <= cutoff)
        ? 'Qualifying CoinGecko trade observed.' : 'No qualifying trade established by this bounded trade request.';
    }
  } catch (error) {
    // Only locally constructed provider and evidence errors are suitable for display.
    observation.reason = error instanceof Error && error.constructor === Error ? error.message :
      'Provider evidence is malformed or unavailable.';
  }
  return observation;
}
