import { existsSync, readFileSync } from 'node:fs';
import { rpcSession } from '../cutoff-proof/rpc.mjs';
const file = new URL('split-transactions.json',import.meta.url);
if (existsSync(file)) throw Error('Preserving existing supplement');
const {proof} = JSON.parse(readFileSync(new URL('labels.json', import.meta.url)))[0];
const session = rpcSession('Solana public mainnet', 'https://api.mainnet-beta.solana.com',2,22);
for (const {write} of proof.boundaries.toReversed()) {
  const tx = await session.transaction(write.signature);
  console.log(write.slot,session.calls.at(-1).http,tx?.transaction.message.accountKeys.filter(k=>proof.boundaries.some(b=>b.vault===k.pubkey)).map(k=>[k.pubkey,k.writable]));
}
if (session.calls.every(c=>c.result)) session.save(file);
