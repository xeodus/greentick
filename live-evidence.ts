import { createHash } from 'node:crypto';
import {
  at, eventsEndpoint, balances, WSOL, rpcUrl, tradeReferences, validReference, withdrawal,
  windowSeconds, type ChainPool, type CoinGeckoCapture, type Observation, type Signature, type TradeRow,
} from './evidence.ts';

import { blockOptions, fromTrade, projectBlock, resolveTie, type OrderedProof } from './cutoff.ts';
import { identities, irene, watchlistOf, type WatchConfig } from './watch-config.ts';
import { decide, materialUsd, quoteFloor } from './policy.ts';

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
  async function json(url: string, label: string, init: RequestInit, timeout = 5000) {
    let response: Response;
    try {
      response = await request(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeout) });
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
    async block(slot: number, vaults: string[]) {
      return projectBlock(await this.rpc('getBlock', [slot, blockOptions]), vaults);
    },
    async rpc(method: string, params: unknown[]) {
      const body = await json(rpc, `Solana ${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }, method === 'getBlock' ? 10000 : 5000);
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

async function transaction(api: Provider, signature: string, account: ReturnType<typeof identities>[number], trigger = false, identified = false): Promise<ChainPool['transaction']> {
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
  // Only the verified withdrawal can independently bind the trigger vaults.
  // A later transfer can update those balances without invoking the pool.
  if (!instruction && !(identified && !trigger && vaults.every(vault =>
    message.accountKeys.some((key: any) => key.pubkey === vault && key.writable === true)))) throw new Error('Finalized transaction lacks the expected pool instruction and vaults.');
  function balances(rows: any) {
    return (Array.isArray(rows) ? rows : []).flatMap((row: any) => {
      const address = message.accountKeys[row?.accountIndex]?.pubkey;
      return vaults.includes(address) ? [{ address, mint: row.mint, owner: row.owner,
        amount: row.uiTokenAmount?.amount, decimals: row.uiTokenAmount?.decimals }] : [];
    });
  }
  return { ...reference, time: new Date(reference.blockTime * 1000).toISOString(),
    instruction: instruction && { programId: instruction.programId, accounts: instruction.accounts },
    logs: Array.isArray(tx.meta.logMessages) ? tx.meta.logMessages : [],
    pre: balances(tx.meta.preTokenBalances), post: balances(tx.meta.postTokenBalances) };
}

async function vaultHistory(api: Provider, vault: string, start: number, cutoff: number, head: number) {
  const rows = await api.rpc('getSignaturesForAddress', [vault, { ...finalized, limit: pageLimit, minContextSlot: head }]);
  if (!Array.isArray(rows) || rows.length > pageLimit || !rows.every((row, index) =>
    validReference(row) && row.confirmationStatus === 'finalized' && Object.hasOwn(row, 'err') &&
    (!index || (rows[index - 1].slot >= row.slot && rows[index - 1].blockTime >= row.blockTime)))) {
    throw new Error('Finalized vault history is malformed or unordered.');
  }
  const closestBefore = rows.find((row) => row.blockTime < start);
  if (new Set(rows.map((r: History) => r.signature)).size !== rows.length) throw Error('Duplicate vault history.');
  const window: History[] = rows.filter((row: History) => row.blockTime >= start && row.blockTime <= cutoff);
  // The finalized head was read before this history request. minContextSlot prevents a stale node from serving it.
  return { vault, oldest: rows.at(-1) as History | undefined,
    closestBefore: closestBefore as Signature | undefined, window };
}

// A successful token-only touch invalidates the joint snapshot, but cannot
// replenish WSOL. Only the verified trigger has independently bound vaults.
async function lowQuote(api: Provider, write: Signature, vault: string, owner: string) {
  const tx = await api.rpc('getTransaction', [write.signature,
    { ...finalized, encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]);
  const keys = tx?.transaction?.message?.accountKeys;
  const rows = tx?.meta?.postTokenBalances;
  if (tx?.meta?.err !== null || tx?.transaction?.signatures?.[0] !== write.signature ||
      tx.slot !== write.slot || tx.blockTime !== write.blockTime || !Array.isArray(keys) || !Array.isArray(rows) ||
      keys.filter(key => key?.pubkey === vault).length !== 1) throw Error('Invalid finalized quote observation.');
  const index = keys.findIndex(key => key?.pubkey === vault && key.writable === true);
  const matches = rows.filter(row => row?.accountIndex === index);
  const balance = matches[0];
  const amount = balance?.uiTokenAmount?.amount;
  if (index < 0 || matches.length !== 1 || balance.owner !== owner || balance.mint !== WSOL ||
      balance.uiTokenAmount?.decimals !== 9 || typeof amount !== 'string' || !/^\d{1,20}$/.test(amount) ||
      BigInt(amount) >= quoteFloor) throw Error('Separate quote observation cannot prove reserve failure.');
  return amount;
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

    async function verifyPool(index: number, pool: Observation['pools'][number]) {
      const { quoteVault, tokenVault } = accounts[index];
      const history = [];
      for (const vault of [quoteVault, tokenVault]) {
        history.push(await vaultHistory(api, vault, start, cutoff, head));
      }
      const readTrades = async () => {
        const body = await api.trades(pool.address, start, cutoff);
        if (!Array.isArray(body?.data) || body.data.length > 300) throw new Error('CoinGecko trade history is invalid.');
        pool.trades = tradeReferences(body.data.map((row: { attributes?: TradeRow }) =>
          ({ ...row?.attributes, pool: pool.address })), pool.address, config.mint);
      };
      const vaults = [quoteVault, tokenVault];
      const [quote, token] = history.map(({window}) => window.filter(row => row.err === null));
      let orderedProof: OrderedProof | undefined;
      let latest: Signature;
      let fetchedTrades = false;
      if (!quote.length || !token.length) {
        if (history.some(h => h.closestBefore && !h.window.some(r => r.err === null))) throw Error('No fresh joint vault observation.');
        await readTrades();
        fetchedTrades = true;
        const anchor = pool.trades.find(t => t.blockTime > start && t.blockTime <= cutoff);
        if (!anchor) throw Error('No qualifying trade anchor within bounded vault history.');
        orderedProof = await fromTrade(api, vaults, anchor, cutoff);
        latest = orderedProof.write;
      } else {
        latest = quote[0];
        if (trigger && index === 0 && latest.slot < token[0].slot && latest.slot <= head &&
            token[0].slot <= head && latest.signature !== token[0].signature &&
            (latest.slot > trigger.slot || latest.signature === trigger.signature) &&
            history.every(h => h.closestBefore && h.window.some(r => r.err === null &&
              r.signature === trigger.signature && r.slot === trigger.slot && r.blockTime === trigger.blockTime))) {
          // For a tied quote slot, require an earlier joint write in canonical
          // order and exact agreement with both vault histories in that slot.
          let order: OrderedProof | undefined;
          if (latest.slot === quote[1]?.slot) {
            if (latest.slot <= trigger.slot) throw Error('Ambiguous withdrawal slot.');
            order = await resolveTie(api, vaults, [quote,token], true);
            latest = order.write;
          }
          const quoteLamports = await lowQuote(api, latest, quoteVault, accounts[index].owner);
          pool.quoteFailure = { policy: order ? 'quote-floor-v2.1' : 'quote-floor-v2', order, vault: quoteVault, quoteLamports,
            signature: latest.signature, slot: latest.slot, blockTime: latest.blockTime,
            finalizedHead: {slot: head, blockTime: headTime}, beforeWindow: history[0].closestBefore!,
            laterTokenReference: token[0] };
          pool.tradeEvidence = 'Quote balance alone fails the floor. No joint reserve claimed.';
          return;
        }
        if (latest.slot !== token[0].slot || !history.every(h => h.oldest && h.oldest.slot < latest.slot)) {
          throw Error('Finalized histories do not establish a common latest slot.');
        }
        if (quote[1]?.slot === latest.slot || token[1]?.slot === latest.slot) {
          orderedProof = await resolveTie(api, vaults, [quote, token]);
          latest = orderedProof.write;
        } else if (!history.every(h => h.closestBefore) || latest.signature !== token[0].signature ||
            latest.blockTime !== token[0].blockTime) {
          throw Error('Incomplete or conflicting vault history.');
        }
      }
      if (trigger && index === 0 && latest.slot === trigger.slot && latest.signature !== trigger.signature &&
          (!orderedProof || ![quote, token].every(rows => rows.some(r => r.signature === trigger.signature)))) {
        throw Error('Missing transaction order relative to the withdrawal.');
      }
      const observed = trigger && latest.signature === trigger.signature ? trigger :
        await transaction(api, latest.signature, accounts[index], false, !!trigger && index === 0);
      const amounts = balances(observed.post, accounts[index]);
      if (!amounts || observed.slot !== latest.slot || observed.blockTime !== latest.blockTime ||
          observed.blockTime < start || observed.blockTime > cutoff) throw Error('Cutoff transaction or balances disagree.');
      pool.reserve = { signature: latest.signature, slot: latest.slot, blockTime: latest.blockTime,
        quoteLamports: amounts.quote, tokenUnits: amounts.token, orderedProof,
        vaultProof: { finalizedHead: { slot: head, blockTime: headTime },
          vaults: history.map(({ vault, closestBefore, oldest }) => ({
            address: vault, beforeWindow: closestBefore, oldestChecked: closestBefore ? undefined : oldest,
          })) } };
      if (BigInt(amounts.quote) < quoteFloor || BigInt(amounts.token) === 0n) {
        pool.tradeEvidence = 'Trade check unnecessary because reserves failed policy.';
        return;
      }
      if (!fetchedTrades) await readTrades();
      pool.tradeEvidence = pool.trades.some((trade) => trade.blockTime > start && trade.blockTime <= cutoff)
        ? 'Qualifying CoinGecko trade observed.' : 'No qualifying trade established by this bounded trade request.';
    }

    let gap: string | null = null;
    for (const [index, pool] of observation.pools.entries()) {
      try {
        await verifyPool(index, pool);
      } catch (error) {
        if (!seed) throw error;
        pool.reserve = null;
        pool.trades = [];
        pool.tradeEvidence = evidenceError(error);
        gap ??= pool.tradeEvidence;
      }
    }
    // One proved pool can establish coverage. A gap can never establish failure.
    if (gap && decide(observation, null).decision !== 'coverage_maintained') observation.reason = gap;
  } catch (error) {
    observation.reason = evidenceError(error);
  }
  return observation;
}

function evidenceError(error: unknown) {
  return error instanceof Error && error.constructor === Error ? error.message :
    'Provider evidence is malformed or unavailable.';
}
