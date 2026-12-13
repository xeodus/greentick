// Fixed historical evidence check. This does not write incident state.
import assert from 'node:assert/strict';

const trigger = '2uF4Xh61rDwxnG9woyxsVQP7zuA6kLFpb3NvnRQeoiSd';
const alternate = '45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5';
const mint = 'pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn';
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const wsol = 'So11111111111111111111111111111111111111112';
const withdrawal = '26VRsUsJnh1Qgmm9duq5gm9Ft4iwy9fPGJTpHKTZoDnWp4LSYFgg22apZ1QVSXcskn4EnK5fKmjgYtmdqmnKG6Wj';
const anchor = '9orft6VYoKSj45mChYWNMg4CBXMg4q2XASXH3e5ihR6dCGmjDGV1NQPm75bSnj118Z1RwPktSAh1qdovra8oYxw';
const start = Date.parse('2026-10-05T08:54:24Z') / 1000;
const cutoff = start + 300;
const at = (time) => Date.parse(time) / 1000;
const key = process.env.COINGECKO_API_KEY;
assert(key && !/[\r\n]/.test(key), 'A valid COINGECKO_API_KEY is required');

async function json(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`${new URL(url).host} HTTP ${response.status}`);
  return response.json();
}
const cg = (path) => json(`https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools/${path}`,
  { headers: { 'x-cg-pro-api-key': key }, redirect: 'error' });
async function rpc(method, params) {
  const response = await json('https://api.mainnet-beta.solana.com', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (response.result == null) throw new Error(`Solana ${method} unavailable`);
  return response.result;
}
const tx = (signature) => rpc('getTransaction', [signature,
  { commitment: 'finalized', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]);
const balances = (transaction, owner, field) => transaction.meta[field]
  .filter((row) => row.owner === owner)
  .map((row) => ({ vault: transaction.transaction.message.accountKeys[row.accountIndex].pubkey,
    mint: row.mint, amount: row.uiTokenAmount.amount, decimals: row.uiTokenAmount.decimals }));
const instructions = (transaction) => [...transaction.transaction.message.instructions,
  ...(transaction.meta.innerInstructions ?? []).flatMap((item) => item.instructions)];

const events = await cg(`${trigger}/liquidity_events?kind=remove&volume_in_usd_greater_than=24999.99&per_page=50`);
const event = events.data.find(({ attributes }) => attributes.tx_hash === withdrawal)?.attributes;
assert(event?.kind === 'remove' && at(event.block_timestamp) === start && Number(event.volume_in_usd) >= 25000);
const removal = await tx(withdrawal);
assert(removal.meta.err === null && removal.transaction.signatures[0] === withdrawal &&
  removal.slot === event.block_number && removal.blockTime === start &&
  removal.meta.logMessages.includes('Program log: Instruction: Withdraw'));
const before = balances(removal, trigger, 'preTokenBalances');
const after = balances(removal, trigger, 'postTokenBalances');
assert(before.length === 2 && after.length === 2);
assert(instructions(removal).some((ix) => ix.programId === 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA' &&
  ix.accounts[0] === trigger && before.every(({ vault }) => ix.accounts.includes(vault))));
assert([mint, usdc].every((m) => {
  const pre = before.find((row) => row.mint === m);
  const post = after.find((row) => row.mint === m);
  return pre && post && pre.vault === post.vault && pre.decimals === post.decimals &&
    BigInt(pre.amount) > BigInt(post.amount);
}));

const book = await cg(`${alternate}/trades/range?from=${start}&to=${cutoff}&per_page=300`);
const trade = book.data.map(({ attributes }) => attributes).filter((row) =>
  at(row.block_timestamp) > start && at(row.block_timestamp) <= cutoff &&
  row.is_anomalous === false && Number(row.volume_in_usd) > 0 &&
  [row.from_token_address, row.to_token_address].includes(mint) &&
  [row.from_token_address, row.to_token_address].includes(wsol))
  .sort((a, b) => b.block_number - a.block_number || a.tx_hash.localeCompare(b.tx_hash))[0];
assert(trade, 'No qualifying alternate trade');
const observed = await tx(trade.tx_hash);
const boundary = await tx(anchor);
assert(observed.slot === trade.block_number && observed.blockTime === at(trade.block_timestamp) &&
  observed.transaction.signatures[0] === trade.tx_hash && observed.meta.err === null);
assert(boundary.blockTime > cutoff && boundary.transaction.signatures[0] === anchor && boundary.meta.err === null);
const reserves = balances(observed, alternate, 'postTokenBalances');
assert(reserves.length === 2 && reserves.some((row) => row.mint === mint && BigInt(row.amount) > 0n) &&
  reserves.some((row) => row.mint === wsol && row.decimals === 9 && BigInt(row.amount) >= 10_000_000_000n));
assert(instructions(observed).some((ix) => ix.programId === 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK' &&
  ix.accounts?.includes(alternate) && reserves.every(({ vault }) => ix.accounts.includes(vault))));
const histories = [];
for (const { vault } of reserves) {
  assert(boundary.transaction.message.accountKeys.some(({ pubkey }) => pubkey === vault));
  const rows = await rpc('getSignaturesForAddress', [vault, { commitment: 'finalized', before: anchor, limit: 50 }]);
  assert(rows.every((row) => Number.isInteger(row.blockTime) && row.confirmationStatus === 'finalized'));
  assert(rows[0]?.blockTime > cutoff && rows.some((row) => row.blockTime < cutoff));
  const last = rows.find((row) => row.blockTime <= cutoff && row.err === null);
  assert(last?.signature === trade.tx_hash && last.slot === trade.block_number);
  histories.push({ vault, newerAnchor: anchor, newerAnchorSlot: boundary.slot, newerAnchorTime: boundary.blockTime,
    throughCutoff: rows.slice(0, rows.indexOf(last) + 1).map(({ signature, slot, blockTime, err }) =>
      ({ signature, slot, blockTime, err })) });
}

console.log(JSON.stringify({ provenance: 'historical', decision: 'coverage_maintained',
  trigger, alternate, cutoff: new Date(cutoff * 1000).toISOString(),
  event: { signature: withdrawal, slot: removal.slot, time: event.block_timestamp, usd: event.volume_in_usd, before, after },
  trade: { signature: trade.tx_hash, slot: observed.slot, time: trade.block_timestamp, usd: trade.volume_in_usd,
    fromMint: trade.from_token_address, toMint: trade.to_token_address, anomalous: trade.is_anomalous },
  reserves, histories }, null, 2));
