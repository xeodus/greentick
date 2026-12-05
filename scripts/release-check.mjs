import { stat } from 'node:fs/promises';
import deployment from '../config/devnet.json' with { type: 'json' };
import { Keypair, PublicKey, SystemProgram, TransactionMessage, TransactionInstruction, VersionedTransaction } from '@solana/web3.js';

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
const resolver = process.env.NEXT_PUBLIC_GREENTICK_PROGRAM_ID;
const [predict, metadata, mint, program] = (await rpc(
  'getMultipleAccounts',
  [deployment.predict, deployment.metadata, deployment.collateral, ...(resolver ? [new PublicKey(resolver).toBase58()] : [])],
  { encoding: 'base64', commitment: 'finalized' },
)).value;
if (!predict?.executable || !metadata?.executable || mint?.owner !== 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' || Buffer.from(mint.data[0], 'base64')[44] !== 6)
  throw new Error('Incompatible devnet dependency.');
if (process.argv.includes('--require-deployed') && !program?.executable)
  throw new Error('The configured resolver must be executable on devnet.');
const artifact = await stat(process.env.GREENTICK_ARTIFACT || new URL('../target/deploy/greentick.so', import.meta.url));
const [programRent, programDataRent, bufferRent] = await Promise.all([
  rpc('getMinimumBalanceForRentExemption', 36),
  rpc('getMinimumBalanceForRentExemption', artifact.size + 45),
  rpc('getMinimumBalanceForRentExemption', artifact.size + 37),
]);
const payer = process.env.GREENTICK_DEPLOYER ? new PublicKey(process.env.GREENTICK_DEPLOYER).toBase58() : null;
const balance = payer ? (await rpc('getBalance', payer, { commitment: 'finalized' })).value : null;
let bufferSimulation = null;
if (payer && process.argv.includes('--simulate-buffer')) {
  const payerKey = new PublicKey(payer);
  const buffer = Keypair.generate().publicKey;
  const loader = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
  const { value: lifetime } = await rpc('getLatestBlockhash', { commitment: 'confirmed' });
  const transaction = new VersionedTransaction(new TransactionMessage({
    payerKey,
    recentBlockhash: lifetime.blockhash,
    instructions: [
      SystemProgram.createAccount({ fromPubkey: payerKey, newAccountPubkey: buffer, lamports: bufferRent, space: artifact.size + 37, programId: loader }),
      new TransactionInstruction({
        programId: loader,
        keys: [{ pubkey: buffer, isWritable: true, isSigner: false }, { pubkey: payerKey, isWritable: false, isSigner: false }],
        data: Buffer.alloc(4),
      }),
    ],
  }).compileToLegacyMessage());
  const { value } = await rpc('simulateTransaction', Buffer.from(transaction.serialize()).toString('base64'), { encoding: 'base64', commitment: 'confirmed', sigVerify: false });
  if (value.err) throw new Error(`Deployment buffer simulation failed: ${JSON.stringify(value.err)}`);
  bufferSimulation = { ok: true, computeUnits: value.unitsConsumed };
}
console.log(JSON.stringify({
  cluster: deployment.cluster, resolver: resolver || null,
  resolverExecutable: !!program?.executable, artifactBytes: artifact.size,
  programRentLamports: programRent + programDataRent,
  temporaryBufferRentLamports: bufferRent, bufferSimulation,
  payer, payerBalanceLamports: balance,
}, null, 2));
