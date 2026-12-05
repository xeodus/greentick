import { stat } from 'node:fs/promises';
import deployment from '../config/devnet.json' with { type: 'json' };
import { PublicKey } from '@solana/web3.js';

const rpcUrl = process.env.SOLANA_DEVNET_RPC_URL || deployment.rpc;
async function rpc(method, ...params) {
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Devnet RPC returned HTTP ${response.status}.`);
  const body = await response.json();
  if (body.error || !('result' in body)) throw new Error(`Devnet RPC rejected ${method}.`);
  return body.result;
}

if (await rpc('getGenesisHash') !== deployment.genesisHash) throw new Error('Wrong Solana cluster.');
const resolver = process.env.NEXT_PUBLIC_DEMOCALL_PROGRAM_ID;
const [predict, metadata, mint, program] = (await rpc(
  'getMultipleAccounts',
  [deployment.predict, deployment.metadata, deployment.collateral, ...(resolver ? [new PublicKey(resolver).toBase58()] : [])],
  { encoding: 'base64', commitment: 'finalized' },
)).value;
if (!predict?.executable || !metadata?.executable || mint?.owner !== 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' || Buffer.from(mint.data[0], 'base64')[44] !== 6)
  throw new Error('Incompatible devnet dependency.');
if (process.argv.includes('--require-deployed') && !program?.executable)
  throw new Error('The configured resolver must be executable on devnet.');
const artifact = await stat(new URL('../target/deploy/democall.so', import.meta.url));
const [programRent, programDataRent] = await Promise.all([
  rpc('getMinimumBalanceForRentExemption', 36),
  rpc('getMinimumBalanceForRentExemption', artifact.size + 45),
]);
const payer = process.env.DEMOCALL_DEPLOYER ? new PublicKey(process.env.DEMOCALL_DEPLOYER).toBase58() : null;
const balance = payer ? (await rpc('getBalance', payer, { commitment: 'finalized' })).value : null;
console.log(JSON.stringify({
  cluster: deployment.cluster, resolver: resolver || null,
  resolverExecutable: !!program?.executable, artifactBytes: artifact.size,
  programRentLamports: programRent + programDataRent,
  payer, payerBalanceLamports: balance,
}, null, 2));
