import { writeFileSync, existsSync } from 'node:fs';

const vaultKeys = (entry) => entry?.transaction?.accountKeys ?? entry?.transaction?.message?.accountKeys;
const txId = (entry) => entry?.transaction?.signatures?.[0];
const blockOpts = { commitment: 'finalized', encoding: 'jsonParsed', transactionDetails: 'accounts', rewards: false,
  maxSupportedTransactionVersion: 1 };
const txnOpts = { commitment: 'finalized', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 };

export function projectTransaction(tx) {
  return tx && {
    slot: tx.slot, blockTime: tx.blockTime,
    transaction: { signatures: tx.transaction?.signatures, message: {
      accountKeys: tx.transaction?.message?.accountKeys, instructions: tx.transaction?.message?.instructions,
    } },
    meta: tx.meta && { err: tx.meta.err, preTokenBalances: tx.meta.preTokenBalances, postTokenBalances: tx.meta.postTokenBalances,
      innerInstructions: tx.meta.innerInstructions },
  };
}

export function projectBlock(block, vaults) {
  if (!block) return null;
  const { blockhash, previousBlockhash, parentSlot, blockTime, transactions } = block;
  return { blockhash, previousBlockhash, parentSlot, blockTime,
    transactionCount: Array.isArray(transactions) ? transactions.length : null,
    missingMetadata: Array.isArray(transactions) ? transactions.flatMap((tx, index) => {
      const keys = vaultKeys(tx);
      const verifiedAccounts = Array.isArray(keys) && keys.every((key) => typeof key?.pubkey === 'string' && typeof key?.writable === 'boolean');
      return !verifiedAccounts || !txId(tx) || !tx.meta || !Object.hasOwn(tx.meta, 'err') ? [index] : [];
    }) : null,
    touches: Array.isArray(transactions) ? transactions.flatMap((tx, index) => {
      const keys = vaultKeys(tx);
      if (!Array.isArray(keys)) return [];
      const writable = keys.filter((key) => vaults.includes(key?.pubkey) && key.writable).map((key) => key.pubkey);
      return writable.length ? [{ index, signature: txId(tx), writable, err: tx.meta?.err }] : [];
    }) : null,
  };
}

export function rpcSession(source, endpoint, cap, seconds) {
  const calls = [];
  const deadline = Date.now() + seconds * 1000;
  const url = new URL(endpoint);
  if (url.protocol !== 'https:') throw Error('Expected an HTTPS RPC endpoint.');
  async function request(method, params, project = (value) => value) {
    if (calls.length >= cap || Date.now() >= deadline) throw Error('This RPC budget was exhausted.');
    const call = { method, params }; calls.push(call);
    try {
      const res = await fetch(url, { method: 'POST', redirect: 'error',
        signal: AbortSignal.timeout(Math.max(1, Math.min(10000, deadline - Date.now()))),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      call.http = res.status;
      if (!res.ok) throw Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (body.error) {
        call.rpcCode = body.error.code;
        throw Error(`RPC error ${body.error.code}`);
      }
      if (!Object.hasOwn(body, 'result')) throw Error('Missing JSON-RPC result');
      call.result = project(body.result);
      return call.result;
    } catch {
      call.error = call.http && call.http !== 200 ? `HTTP ${call.http}` :
        call.rpcCode !== undefined ? `RPC error ${call.rpcCode}` : 'Unavailable or invalid RPC response';
      return null;
    }
  }
  return { source, calls, request,
    transaction: (signature) => request('getTransaction', [signature, txnOpts], projectTransaction),
    block: (slot, vaults) => request('getBlock', [slot, blockOpts], (block) => projectBlock(block, vaults)),
    save: (path) => {
      if (existsSync(path)) throw Error('Preserving prior capture.');
      writeFileSync(path, JSON.stringify({ source, cap, seconds, calls }, null, 2) + '\n', { flag: 'wx' });
    },
  };
}
