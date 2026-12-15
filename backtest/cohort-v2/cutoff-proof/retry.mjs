import { existsSync } from 'node:fs';
import { original, pathFor } from './capture.mjs';
import { rpcSession } from './rpc.mjs';

const path = pathFor(0, 'retry');
if (existsSync(path)) throw Error('Preserving existing retry.');
const {quoteVault, tokenVault} = original[0].capture.config.pools[1];
const vaults = [quoteVault, tokenVault];
const session = rpcSession('Solana mainnet public retry', 'https://api.mainnet-beta.solana.com', 2, 22);
const block = await session.block(481195649, vaults);
const writes = vaults.map(v => block?.touches?.findLast(t => t.err === null && t.writable.includes(v)));
if (writes[0] && writes[0].signature === writes[1]?.signature) await session.transaction(writes[0].signature);
console.log(session.calls.map(({http,error})=>({http,error})),writes[0]);
if (session.calls[0].http) session.save(path);
