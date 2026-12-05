import { Buffer } from 'buffer';
import { PublicKey } from '@solana/web3.js';

import deployment from '../../config/devnet.json';
import idl from '../../config/resolver.idl.json';

export const PM_PROGRAM = deployment.predict;
export const MOCK_USDC = deployment.collateral;
export const DEFAULT_RULE_PROGRAM = deployment.localResolver;

function instructionDiscriminator(name: string) {
  const instruction = idl.instructions.find(entry => entry.name === name);
  if (!instruction) throw new Error(`Missing resolver instruction ${name}.`);
  return Buffer.from(instruction.discriminator).toString('hex');
}

export const discriminator = {
  rule: Buffer.from(idl.accounts[0].discriminator).toString('hex'),
  create: instructionDiscriminator('create_milestone'),
  attest: instructionDiscriminator('attest'),
  settle: instructionDiscriminator('settle')
};
export function getRuleAddress(market: string, programId: string) {
  return PublicKey.findProgramAddressSync([Buffer.from('milestone'), new PublicKey(market).toBuffer()],new PublicKey(programId))[0].toBase58();
}
export function authorityAddress(rule: PublicKey, program: PublicKey) {
  return PublicKey.findProgramAddressSync([Buffer.from('authority'),rule.toBuffer()],program)[0];
}
export function parseAmount(value: string) {
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(value)) throw new Error('Enter a positive mUSDC amount with up to six decimals.');
  const [whole, fraction=''] = value.split('.');
  const amount = BigInt(whole)*1000000n + BigInt(fraction.padEnd(6,'0'));
  if (amount < 1n || amount > BigInt(Number.MAX_SAFE_INTEGER)/200n) throw new Error('Amount exceeds the supported quote range.');
  return amount;
}
export function formatAmount(amount: bigint) {
  return (amount/1000000n).toString() + (amount%1000000n ? '.' + (amount%1000000n).toString().padStart(6,'0').replace(/0+$/,'') : '');
}
export function encodeString(value:string,max:number) {
  const bytes=Buffer.from(value,'utf8');
  if (!bytes.length || bytes.length>max) throw new Error(`Text must use 1–${max} UTF-8 bytes.`);
  const length=Buffer.alloc(4); length.writeUInt32LE(bytes.length);
  return Buffer.concat([length,bytes]);
}
export function u64(value: bigint | number) {
  const bytes=Buffer.alloc(8); bytes.writeBigUInt64LE(BigInt(value)); return bytes;
}
export function decodeRule(data: Uint8Array) {
  const bytes=Buffer.from(data);
  if (bytes.subarray(0,8).toString('hex')!==discriminator.rule) throw new Error('Invalid milestone discriminator.');
  let cursor=8;
  function take(length:number) {
    if(cursor+length>bytes.length) throw new Error('Truncated milestone account.');
    const value=bytes.subarray(cursor,cursor+length); cursor+=length; return value;
  }
  function address() { return new PublicKey(take(32)).toBase58(); }
  function str(max:number) {
    const length=take(4).readUInt32LE();
    if(length>max) throw new Error('Invalid milestone string length.');
    return new TextDecoder('utf-8',{fatal:true}).decode(take(length));
  }
  const organizer=address(), market=address(), reviewers=[address(),address(),address()];
  const tradingClose=Number(take(8).readBigInt64LE()), reviewDeadline=Number(take(8).readBigInt64LE());
  const title=str(64), criterion=str(240), approvals=[str(192),str(192),str(192)];
  const outcome=take(1)[0];
  if(outcome!==0 && outcome!==1 && outcome!==2) throw new Error('Invalid outcome.');
  return {organizer,market,reviewers,tradingClose,reviewDeadline,title,criterion,approvals,outcome:outcome as 0|1|2};
}
