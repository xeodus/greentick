import { getWallets } from '@wallet-standard/app';
import type {WalletAccount} from '@wallet-standard/base';
import { Connection, PublicKey, Transaction, VersionedTransaction, type TransactionInstruction } from '@solana/web3.js';
import bs58 from 'bs58';

const CHAIN = 'solana:devnet';
import deployment from '../../config/devnet.json';
const DEVNET_GENESIS=deployment.genesisHash;
export interface Session {
  address: string;
  sign: (bytes:Uint8Array)=>Promise<Uint8Array>;
}
type Connect = {connect():Promise<{accounts:readonly WalletAccount[]}>};
type Sign = {signTransaction(input:{account:WalletAccount;chain:typeof CHAIN;transaction:Uint8Array}):Promise<readonly {signedTransaction:Uint8Array}[]>};
export function discoverWallets(){
  return getWallets().get().filter(w=>w.chains.includes(CHAIN) && 'standard:connect' in w.features && 'solana:signTransaction' in w.features).map(w=>({
    name:w.name,icon:w.icon,connect:async():Promise<Session>=>{
      const {accounts}=await (w.features['standard:connect'] as Connect).connect();
      const account=accounts.find(a=>a.chains.includes(CHAIN) && a.features.includes('solana:signTransaction'));
      if(!account) throw new Error('Select a wallet account that supports Solana devnet.');
      return {address:account.address,sign:async(transaction)=>{
        if(!w.accounts.some(a=>a.address===account.address)) throw new Error('Wallet account changed. Reconnect to continue.');
        const [signed]=await (w.features['solana:signTransaction'] as Sign).signTransaction({account,chain:CHAIN,transaction});
        if(!signed) throw new Error('Wallet returned no signed transaction.');
        return signed.signedTransaction;
      }};
    }
  }));
}
export function connection() {
  return new Connection(new URL('/api/rpc',window.location.origin).href,{
    commitment:'confirmed',disableRetryOnRateLimit:true,
    fetch:(url,options)=>fetch(url,{...options,signal:AbortSignal.timeout(12000)})
  });
}
export const receiptKey = 'greentick.devnet.receipt.v1';
export interface PendingReceipt {
  signature: string;
  status: 'unknown';
  expiry: number;
  market?: string;
}
export class PendingTransactionError extends Error {
  readonly signature:string;
  constructor(readonly pending: PendingReceipt) {
    super('Confirmation is pending. Check this signature before retrying.');
    this.name='PendingTransactionError'; this.signature=pending.signature;
  }
}
export async function reconcileSignature(signature:string,conn=connection(),expiry?:number):Promise<'failed'|'confirmed'|'unknown'|'expired'> {
  const {value:[status]}=await conn.getSignatureStatuses([signature],{searchTransactionHistory:true});
  if(status?.err) return 'failed';
  if(status?.confirmationStatus==='finalized'||status?.confirmationStatus==='confirmed') return 'confirmed';
  if (!status && expiry !== undefined && await conn.getBlockHeight('finalized') > expiry) return 'expired';
  return 'unknown';
}
export async function submit(conn:Connection,session:Session,ixs:TransactionInstruction[],market?:string) {
  if(await conn.getGenesisHash()!==DEVNET_GENESIS) throw new Error('RPC is not connected to Solana devnet.');
  const {blockhash,lastValidBlockHeight}=await conn.getLatestBlockhash('confirmed');
  const tx=new Transaction({feePayer:new PublicKey(session.address),recentBlockhash:blockhash}).add(...ixs);
  const message=tx.serializeMessage();
  if(message.byteLength+65>1232) throw new Error('Transaction exceeds the Solana packet limit. Shorten the title and criterion.');
  const unsigned=tx.serialize({requireAllSignatures:false,verifySignatures:false});
  const sim=await conn.simulateTransaction(VersionedTransaction.deserialize(unsigned),{sigVerify:false,commitment:'confirmed'});
  if(sim.value.err) throw new Error('Simulation failed: '+JSON.stringify(sim.value.err)+'. '+(sim.value.logs?.slice(-3).join(' ')??''));
  const signed=Transaction.from(await session.sign(unsigned));
  if(!signed.serializeMessage().equals(message) || !signed.signature || !signed.verifySignatures()) throw new Error('Wallet returned an invalid or changed transaction.');
  const signature=bs58.encode(signed.signature);
  const pending: PendingReceipt = {signature, status: 'unknown', expiry: lastValidBlockHeight, market};
  if (typeof window !== 'undefined') window.localStorage.setItem(receiptKey, JSON.stringify(pending));
  try {
    const actual=await conn.sendRawTransaction(signed.serialize(),{skipPreflight:false,preflightCommitment:'confirmed',maxRetries:2});
    if(actual!==signature) throw new Error('RPC returned a different signature.');
  } catch {
    // A response can be lost after successful broadcast. Never automatically sign another transaction.
    throw new PendingTransactionError(pending);
  }
  const deadline=Date.now()+35000;
  while(Date.now()<deadline) {
    const status=await reconcileSignature(signature,conn).catch(()=>'unknown');
    if(status==='confirmed') return signature;
    if(status==='failed') {
      if (typeof window !== 'undefined') window.localStorage.setItem(receiptKey, JSON.stringify({...pending,status}));
      throw new Error('Transaction failed on devnet. Signature '+signature);
    }
    await new Promise(resolve=>setTimeout(resolve,1400));
  }
  throw new PendingTransactionError(pending);
}
