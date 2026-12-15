import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { balances, belongsToPool, response, rpcKeys, tradeUrl, verifyTrigger } from '../../assess.mjs';
import { applyReplay } from '../../../state.ts';
import { original, report, pathFor, savedHistories } from './capture.mjs';

const here = new URL('./', import.meta.url);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const quoteMint = 'So11111111111111111111111111111111111111112';
const signatureFormat = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const get = (capture, method, key) => capture?.calls.find((call) => call.method === method && call.params[0] === key);
const blockAt = (capture, slot) => get(capture, 'getBlock', slot)?.result;
const stateTx = (capture, id) => get(capture, 'getTransaction', id)?.result;

function completeBlock(block) {
  if (!Number.isSafeInteger(block?.blockTime) || !Number.isSafeInteger(block.parentSlot) ||
      typeof block.blockhash !== 'string' || typeof block.previousBlockhash !== 'string' ||
      !Number.isSafeInteger(block.transactionCount) || block.transactionCount < 0 ||
      !Array.isArray(block.missingMetadata) || block.missingMetadata.length ||
      !Array.isArray(block.touches)) return false;
  return block.touches.every((touch, index) => Number.isSafeInteger(touch.index) && touch.index >= 0 &&
    touch.index < block.transactionCount && (index === 0 || block.touches[index - 1].index < touch.index) &&
    signatureFormat.test(touch.signature) && Object.hasOwn(touch, 'err') && Array.isArray(touch.writable));
}

const vaultsFor = (pool) => [pool.quoteVault, pool.tokenVault];
const lastInBlock = (block, vault) => block.touches.findLast((touch) => touch.err === null && touch.writable.includes(vault));
const validTime = (row, time) => time >= Date.parse(row.candidate.seed.block_timestamp) / 1000 && time <= row.cutoff;
const sameWrite = (writes) => writes.every((write) => !!write && write.signature === writes[0].signature &&
  write.slot === writes[0].slot && write.blockTime === writes[0].blockTime);

function checkTx(tx, write, row, pool) {
  if (tx?.meta?.err !== null || tx.transaction?.signatures?.[0] !== write.signature ||
      tx.slot !== write.slot || tx.blockTime !== write.blockTime || !validTime(row, write.blockTime)) return null;
  const keys = tx.transaction.message?.accountKeys;
  if (!Array.isArray(keys) || vaultsFor(pool).some((id) => !keys.some((key) => key.pubkey === id && key.writable === true))) return null;
  return balances(tx, pool, row.capture.config.mint, row.capture.config.tokenDecimals, 'post');
}

export function fromAnchor(row, pool, trade, capture) {
  const gap = (reason, extra = {}) => ({ gap: reason, ...extra });
  const anchorTx = stateTx(capture, trade.tx_hash);
  const anchorWrite = { signature: trade.tx_hash, slot: trade.block_number, blockTime: Date.parse(trade.block_timestamp) / 1000 };
  const anchorBalances = checkTx(anchorTx, anchorWrite, row, pool);
  if (!anchorBalances || !belongsToPool(anchorTx, pool)) return gap('Finalized trade and historical pool vault metadata do not agree.');
  const anchor = { ...anchorWrite, ...anchorBalances };
  const slots = get(capture, 'getBlocksWithLimit', anchor.slot)?.result;
  if (!Array.isArray(slots) || slots[0] !== anchor.slot ||
      !slots.every((slot, i) => Number.isSafeInteger(slot) && (!i || slot > slots[i - 1]))) {
    return gap('Could not enumerate finalized blocks from the trade slot.', { anchor });
  }
  const vaults = vaultsFor(pool);
  const writes = [null, null];
  let prev, prevSlot, upper;
  const trace = [];
  for (const slot of slots) {
    const block = blockAt(capture, slot);
    if (!completeBlock(block)) return gap(`Finalized block ${slot} lacks complete ordered account data.`, { anchor, trace });
    if (prev && (block.parentSlot !== prevSlot || block.previousBlockhash !== prev.blockhash || block.blockTime < prev.blockTime)) {
      return gap(`Finalized block ${slot} does not link to its predecessor in slot and hash order.`, { anchor, trace });
    }
    if (slot === anchor.slot) {
      const touch = block.touches.find(({signature}) => signature === anchor.signature);
      if (block.blockTime !== anchor.blockTime || !touch || touch.err !== null ||
          !vaults.every((vault) => touch.writable.includes(vault))) return gap('Anchor trade missing from canonical vault order.', { anchor, trace });
      anchor.index = touch.index;
    }
    trace.push({ slot, time: block.blockTime, parentSlot: block.parentSlot, hash: block.blockhash,
      previousBlockhash: block.previousBlockhash, touches: block.blockTime <= row.cutoff ? block.touches : undefined });
    if (block.blockTime > row.cutoff) { upper = { slot, time: block.blockTime }; break; }
    for (const [index, vault] of vaults.entries()) {
      const last = lastInBlock(block, vault);
      if (last) writes[index] = { ...last, slot, blockTime: block.blockTime };
    }
    prev = block;
    prevSlot = slot;
  }
  if (!upper) return gap('No linked finalized successor strictly after the cutoff.', { anchor, trace });
  if (!sameWrite(writes)) return gap('The last successful writes differ between the two watched vaults.', { anchor, trace, upper });
  const write = writes[0];
  const verified = checkTx(stateTx(capture, write.signature), write, row, pool);
  if (!verified) return gap('The last write lacks verifiable historical mint, owner or balance metadata.', { anchor, trace, upper, write });
  return { anchor, trace, upper, write, balances: verified };
}

export function fromHistory(row, pool, captures) {
  const histories = savedHistories(row, pool);
  const writes = [];
  const boundaries = [];
  for (const { vault, head, headTime, pages, before } of histories) {
    const all = pages.flat();
    if (!Number.isSafeInteger(head) || !Number.isSafeInteger(headTime) || headTime <= row.cutoff ||
        (pages.length > 1 && (pages[0].length !== 1000 || before !== pages[0].at(-1).signature)) ||
        !all.length || new Set(all.map(({signature}) => signature)).size !== all.length ||
        !all.every((entry, i) => signatureFormat.test(entry.signature) && entry.confirmationStatus === 'finalized' &&
          Number.isSafeInteger(entry.slot) && Number.isSafeInteger(entry.blockTime) && Object.hasOwn(entry, 'err') &&
          (!i || (entry.slot <= all[i-1].slot && entry.blockTime <= all[i-1].blockTime)))) {
      return { gap: `Saved finalized history for ${vault} does not establish an ordered cursor chain.` };
    }
    const eligible = all.filter((entry) => entry.err === null && entry.blockTime <= row.cutoff);
    const latest = eligible[0];
    if (!latest || !validTime(row, latest.blockTime)) return { gap: `No fresh successful observation at cutoff for ${vault}.` };
    const tied = eligible.filter((row) => row.slot === latest.slot);
    // If the saved prefix ends in the winning slot, block order still verifies
    // which transaction wins and whether the prefix contains that write.
    const block = captures.map((source) => blockAt(source, latest.slot)).find(completeBlock);
    let write = latest;
    if (block && block.blockTime === latest.blockTime) {
      const taken = lastInBlock(block, vault);
      if (!taken || !tied.some((entry) => entry.signature === taken.signature)) {
        return { gap: `Canonical latest write for ${vault} disagrees with saved vault history in slot ${latest.slot}.` };
      }
      write = { ...latest, ...taken };
    } else if (tied.length !== 1 || all.at(-1).slot >= latest.slot) {
      const attempts = captures.filter(Boolean).map((source) => ({ source: source.source,
        http: get(source, 'getBlock', latest.slot)?.http ?? null }));
      return { gap: `Canonical order in slot ${latest.slot} is missing for ${tied.length} tied successful writes to ${vault}.`,
        attempts, slot: latest.slot, time: latest.blockTime, tiedSignatures: tied.map(({signature}) => signature), priorBoundaries: boundaries };
    }
    boundaries.push({ vault, head, headTime, before, pageSizes: pages.map((page) => page.length),
      newest: all[0], oldest: all.at(-1), tied: tied.length, write,
      orderedTouches: block?.touches });
    writes.push(write);
  }
  if (!sameWrite(writes)) return { gap: 'The last successful writes differ between the two watched vaults.', boundaries };
  const write = writes[0];
  const tx = captures.map((source) => stateTx(source, write.signature)).find(Boolean) ??
    response(row.capture, rpcKeys.tx(write.signature))?.result;
  const verified = checkTx(tx, write, row, pool);
  return verified ? { boundaries, write, balances: verified } :
    { gap: 'The last write lacks verifiable historical mint, owner or balance metadata.', boundaries, write };
}

function transport(index) {
  return ['primary', 'archive'].flatMap((mode) => {
    const path = pathFor(index, mode);
    return existsSync(path) ? [JSON.parse(readFileSync(path, 'utf8'))] : [];
  });
}

export function independent(index, cutoffTrades, extra = []) {
  const row = original[index];
  const frozen = report.rows[index];
  const captures = [...transport(index), ...extra];
  const triggerGap = verifyTrigger(row.capture);
  assert.equal(triggerGap, null);
  assert.equal(frozen.materiality.gap, null);
  assert.equal(row.candidate.seed.tx_hash, cutoffTrades[index].signature);
  const pools = row.capture.config.pools.map((pool) => {
    const start = Date.parse(row.candidate.seed.block_timestamp) / 1000;
    const page = cutoffTrades[index].responses[tradeUrl(pool.address, start, row.cutoff)]?.body;
    const trade = page?.data?.find(({attributes}) =>
      attributes.is_anomalous === false && signatureFormat.test(attributes.tx_hash) &&
      Date.parse(attributes.block_timestamp) / 1000 > start && Date.parse(attributes.block_timestamp) / 1000 <= row.cutoff &&
      attributes.block_number > row.candidate.seed.block_number && /^\d+(\.\d+)?$/.test(attributes.volume_in_usd) && /[1-9]/.test(attributes.volume_in_usd) &&
      [attributes.from_token_address, attributes.to_token_address].sort().join('/') === [quoteMint, row.capture.config.mint].sort().join('/'));
    const proof = index === 0 ? fromHistory(row, pool, captures) :
      captures.map((source) => fromAnchor(row, pool, trade.attributes, source)).find(({balances}) => balances) ??
      (captures.length ? fromAnchor(row, pool, trade.attributes, captures.at(-1)) : {gap: 'Primary capture missing.'});
    const enough = proof.balances && BigInt(proof.balances.quote) >= 10_000_000_000n && BigInt(proof.balances.token) > 0n;
    const verdict = proof.balances && !enough ? 'fail' : enough && trade ? 'pass' :
      enough && page?.meta?.next_cursor === null && Array.isArray(page.data) && page.data.length === 0 ? 'fail' : 'unknown';
    return { pool: pool.address, quoteVault: pool.quoteVault, tokenVault: pool.tokenVault,
      trade: trade?.attributes ?? null, tradeSourceId: trade?.id ?? null, verdict, proof };
  });
  const label = pools.some(({verdict}) => verdict === 'pass') ? 'confirmed_covered' :
    pools.every(({verdict}) => verdict === 'fail') ? 'confirmed_breach' : 'indeterminate';
  return { token: frozen.token, withdrawal: frozen.withdrawal, cutoff: frozen.cutoff, usd: frozen.usd,
    sourceId: frozen.sourceId, signature: frozen.signature, label, pools,
    providers: captures.map(({source,calls}) => ({source,calls: calls.length})) };
}

function policyReplay(independent, row) {
  const { capture, cutoff } = row;
  const { config, seed } = capture;
  const start = Date.parse(seed.block_timestamp) / 1000;
  const watchlist = { name: config.name, mint: config.mint, pools: config.pools.map(({address, name}) => ({address,name})) };
  return applyReplay(':memory:', { watchlist, cutoff, kind: 'withdrawal', provenance: 'historical', reason: null,
    event: { signature: seed.tx_hash, pool: config.pools[0].address, blockTime: start, slot: seed.block_number, volumeUsd: seed.volume_in_usd },
    pools: watchlist.pools.map((pool, index) => {
      const { proof, trade } = independent.pools[index];
      return { ...pool, reserve: proof.balances ? { signature: proof.write.signature, slot: proof.write.slot, blockTime: proof.write.blockTime,
        quoteLamports: proof.balances.quote, tokenUnits: proof.balances.token } : null,
        trades: trade ? [{ signature: trade.tx_hash, slot: trade.block_number, blockTime: Date.parse(trade.block_timestamp)/1000 }] : [] };
    }),
  });
}

if (import.meta.main) {
  const trades = JSON.parse(readFileSync(new URL('../cutoff-trades.json', here), 'utf8'));
  const assessments = original.map((_, index) => independent(index, trades));
  const labels = new URL('independent-labels.json', here);
  if (process.argv.includes('--freeze-labels')) writeFileSync(labels, JSON.stringify(assessments, null, 2) + '\n', {flag: 'wx'});
  assert.deepEqual(JSON.parse(JSON.stringify(assessments)), JSON.parse(readFileSync(labels, 'utf8')), 'Independent labels or source evidence changed.');

  const baseline = JSON.parse(execFileSync(process.execPath, ['backtest/cohort-v2/evidence.mjs'], { cwd: root, encoding: 'utf8' }));
  const rows = assessments.map((item, index) => ({ ...item, originalReplay: baseline.rows[index].greentick.verdict,
    policyReplayWithCutoffProof: policyReplay(item, original[index]).decision }));
  console.log(JSON.stringify({ gate: rows.every((row) => row.label !== 'indeterminate') ? 'pass' : 'blocked',
    note: 'Original CLI versus the same policy given independently reconstructed cutoff observations. This is a three-case data-quality gate.',
    rows }, null, 2));
}
