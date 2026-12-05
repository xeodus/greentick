import test from 'node:test';
import assert from 'node:assert/strict';
import {Connection,Keypair,PublicKey,Transaction,TransactionInstruction} from '@solana/web3.js';
import {PmAmmClient} from '@pm-amm/sdk';
import {launchInstructions} from './client';
import { DEFAULT_RULE_PROGRAM, MOCK_USDC, PM_PROGRAM, discriminator } from './rule';
import {PendingTransactionError,submit} from './transport';

test('SDK assembles an atomic funded market within one legacy packet',async()=>{
  const conn=new Connection('http://localhost:8899'),org=Keypair.generate().publicKey;
  const client=PmAmmClient.readOnly(conn,new PublicKey(PM_PROGRAM),new PublicKey(MOCK_USDC));
  const end=Math.floor(Date.now()/1000)+600;
  const {market,ixs}=await launchInstructions(client,new PublicKey(DEFAULT_RULE_PROGRAM),org,171n,{
    title:'Will the preview ship on time?',criterion:'A public deployment and a successful test run by the deadline.',
    reviewers:Array.from({length:3},()=>Keypair.generate().publicKey.toBase58()),tradingClose:end,reviewDeadline:end+600,seedAmount:'50'
  });
  const [create,deposit]=ixs.slice(-2);
  assert.equal(create.data.subarray(0,8).toString('hex'),discriminator.create);
  assert.equal(deposit.programId.toBase58(),PM_PROGRAM);
  assert.equal(deposit.data.subarray(0,8).toString('hex'),'f5633b199747e9f9');
  assert.equal(deposit.data.readBigUInt64LE(8),50_000_000n);
  assert.ok(create.keys[4].pubkey.equals(market));
  assert.ok(deposit.keys[1].pubkey.equals(market));
  const tx=new Transaction({recentBlockhash:PublicKey.default.toBase58(),feePayer:org}).add(...ixs);
  const size=tx.serialize({verifySignatures:false,requireAllSignatures:false}).length;
  assert.ok(size<=1232, String(size));
});
test('dropped broadcast response returns the signed signature without retry',async()=>{
  const payer=Keypair.generate();let sent=0;
  const conn={
    getGenesisHash:async()=>'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    getLatestBlockhash:async()=>({blockhash:PublicKey.default.toBase58()}),
    simulateTransaction:async()=>({value:{err:null}}),
    sendRawTransaction:async()=>{sent++; throw Error('Disconnected');}
  } as unknown as Connection;
  const session={address:payer.publicKey.toBase58(),sign:async(bytes:Uint8Array)=>{
    const tx=Transaction.from(bytes); tx.sign(payer);return tx.serialize();
  }};
  const instruction=new TransactionInstruction({programId:new PublicKey(DEFAULT_RULE_PROGRAM),keys:[],data:Buffer.alloc(0)});
  await assert.rejects(()=>submit(conn,session,[instruction]),(e)=>e instanceof PendingTransactionError && e.signature.length>80);
  assert.equal(sent,1);
});

test('a wallet-signed receipt is durable before broadcast begins', async () => {
  const payer = Keypair.generate();
  const disk = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: { setItem: (key: string, value: string) => disk.set(key, value) } },
  });
  try {
    const session = {
      address: payer.publicKey.toBase58(),
      sign: async (bytes: Uint8Array) => {
        const tx = Transaction.from(bytes);
        tx.sign(payer);
        return tx.serialize();
      },
    };
    const instruction = new TransactionInstruction({
      programId: new PublicKey(DEFAULT_RULE_PROGRAM), keys: [], data: Buffer.alloc(0),
    });
    const market = Keypair.generate().publicKey.toBase58();
    const conn = {
      getGenesisHash: async () => 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
      getLatestBlockhash: async () => ({ blockhash: PublicKey.default.toBase58(), lastValidBlockHeight: 150 }),
      simulateTransaction: async () => ({ value: { err: null } }),
      sendRawTransaction: async () => {
        const saved = JSON.parse(disk.get('greentick.devnet.receipt.v1')!);
        assert.equal(saved.expiry, 150);
        assert.equal(saved.market, market);
        assert.equal(saved.status, 'unknown');
        throw new Error('Response lost');
      },
    } as unknown as Connection;
    await assert.rejects(() => submit(conn, session, [instruction], market), PendingTransactionError);
    assert.equal(disk.size, 1);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
