import { Buffer } from 'buffer';
import { PmAmmClient, PROTOCOL_DAO, type MarketAccount } from '@pm-amm/sdk';
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, unpackAccount } from '@solana/spl-token';
import { ComputeBudgetProgram, PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY, TransactionInstruction, type AccountMeta, type Connection } from '@solana/web3.js';
import { PM_PROGRAM, MOCK_USDC, DEFAULT_RULE_PROGRAM, authorityAddress, decodeRule, discriminator, encodeString, formatAmount, getRuleAddress, parseAmount, u64 } from './rule';
import { marketState, minOutput, quoteSwap } from './vendor/pm-amm-helpers';
import { connection, submit, type Session } from './transport';
export { receiptKey, discoverWallets, PendingTransactionError, reconcileSignature, type Session } from './transport';

const pm = new PublicKey(PM_PROGRAM);
const mint = new PublicKey(MOCK_USDC);
const budget = () => ComputeBudgetProgram.setComputeUnitLimit({units:1400000});
function setup(write=false) {
  const configured=process.env.NEXT_PUBLIC_GREENTICK_PROGRAM_ID;
  if(write && !configured) throw new Error('Live actions require a configured devnet deployment.');
  const program=new PublicKey(configured||DEFAULT_RULE_PROGRAM);
  const conn=connection();
  return {conn,program,client:PmAmmClient.readOnly(conn,pm,mint)};
}
type Context=ReturnType<typeof setup>;
const meta=(pubkey:PublicKey,isWritable=false,isSigner=false):AccountMeta=>({pubkey,isWritable,isSigner});
function accountKeys(market:PublicKey,program:PublicKey) {
  const rule=new PublicKey(getRuleAddress(market.toBase58(),program.toBase58()));
  return {rule,authority:authorityAddress(rule,program)};
}
async function snapshot({conn,client,program}:Context,market:PublicKey) {
  const {rule,authority}=accountKeys(market,program);
  const [ruleAccount,marketAccount]=await conn.getMultipleAccountsInfo([rule,market]);
  if(!ruleAccount?.owner.equals(program)||!marketAccount?.owner.equals(pm)) throw new Error('Milestone or market account was not found on devnet.');
  const terms=decodeRule(ruleAccount.data);
  const amm=client.program.coder.accounts.decode<MarketAccount>('market',marketAccount.data);
  if (terms.market!==market.toBase58() || !amm.collateralMint.equals(mint) || !amm.authority.equals(authority) || !client.marketPda(BigInt(amm.marketId.toString())).equals(market) || terms.tradingClose!==amm.endTs.toNumber() || terms.outcome!==amm.winningSide) throw new Error('Market accounts do not match the milestone.');
  return {terms,amm};
}
function ataIx(payer:PublicKey,owner:PublicKey,token:PublicKey) {
  return createAssociatedTokenAccountIdempotentInstruction(payer,getAssociatedTokenAddressSync(token,owner,true),owner,token);
}
async function balances(conn:Connection,owner:PublicKey,tokens:PublicKey[]) {
  const addresses=tokens.map(token=>getAssociatedTokenAddressSync(token,owner,true));
  return (await conn.getMultipleAccountsInfo(addresses)).map((info,i)=>info?formatAmount(unpackAccount(addresses[i],info).amount):'0');
}
export async function readMilestone(address:string,walletAddress?:string) {
  const ctx=setup(),market=new PublicKey(address);
  const {terms,amm}=await snapshot(ctx,market);
  const wallet=walletAddress?new PublicKey(walletAddress):null;
  const [[yesBalance,noBalance,usdcBalance],lp]=wallet?await Promise.all([
    balances(ctx.conn,wallet,[amm.yesMint,amm.noMint,mint]),
    ctx.client.fetchLpPosition(market,wallet)
  ]):[['0','0','0'],null];
  return {...terms,yesPrice:marketState(amm).price,yesBalance,noBalance,usdcBalance,lpShares:lp?.shares.toString()??'0'};
}

export interface CreateInput {
  title:string;criterion:string;reviewers:readonly string[];tradingClose:number;reviewDeadline:number;seedAmount:string;
}
export const AUTHORITY_FUNDING_LAMPORTS=60_000_000;
export async function launchInstructions(client:PmAmmClient,program:PublicKey,organizer:PublicKey,id:bigint,input:CreateInput) {
  const market=client.marketPda(id),{rule,authority}=accountKeys(market,program);
  const reviewers=input.reviewers.map(k=>new PublicKey(k));
  if(reviewers.length!==3 || new Set(reviewers.map(k=>k.toBase58())).size!==3 || reviewers.some(k=>!PublicKey.isOnCurve(k.toBytes())||k.equals(PublicKey.default))) throw new Error('Enter three distinct reviewer wallet addresses.');
  if(input.tradingClose<=Date.now()/1000+300 || input.reviewDeadline<=input.tradingClose) throw new Error('Trading must run for more than five minutes and review must follow trading.');
  const upstream=await client.ix.initializeMarket({authority,marketId:id,endTs:input.tradingClose,name:input.title,initialPriceBps:5000});
  if(!upstream.keys[0].pubkey.equals(authority) || !upstream.keys[1].pubkey.equals(market)) throw new Error('Unexpected sponsor instruction layout.');
  const create=new TransactionInstruction({
    programId:program,keys:[meta(organizer,true,true),meta(rule,true),meta(authority,true),meta(pm),...upstream.keys.slice(1),meta(SYSVAR_INSTRUCTIONS_PUBKEY)],
    data:Buffer.concat([Buffer.from(discriminator.create,'hex'),u64(id),u64(input.tradingClose),u64(input.reviewDeadline),encodeString(input.title.trim(),64),encodeString(input.criterion.trim(),240),...reviewers.map(k=>k.toBuffer()),u64(AUTHORITY_FUNDING_LAMPORTS)])
  });
  const deposit=await client.ix.depositLiquidity({signer:organizer,market,amount:parseAmount(input.seedAmount)});
  return {market,ixs:[budget(),ataIx(organizer,authority,mint),ataIx(organizer,PROTOCOL_DAO,mint),create,deposit]};
}
export async function createMilestone(session:Session,input:CreateInput) {
  const ctx=setup(true);
  const id=Buffer.from(crypto.getRandomValues(new Uint8Array(6))).readUIntLE(0,6);
  const {market,ixs}=await launchInstructions(ctx.client,ctx.program,new PublicKey(session.address),BigInt(id),input);
  const signature=await submit(ctx.conn,session,ixs,market.toBase58());
  return {market:market.toBase58(),signature};
}
type Side='yes'|'no';
export async function getQuote(address:string,side:Side,amount:string) {
  const ctx=setup(),{amm}=await snapshot(ctx,new PublicKey(address));
  const now=Math.floor(Date.now()/1000);
  if(side!=='yes' && side!=='no') throw new Error('Choose YES or NO.');
  const q=quoteSwap(amm,side==='yes'?'usdcToYes':'usdcToNo',Number(parseAmount(amount)),now);
  const minimum=minOutput(q);
  if(!Number.isSafeInteger(q.out)||!Number.isSafeInteger(minimum)||minimum<1) throw new Error('The market cannot quote this amount.');
  return {market:address,side,amount,output:formatAmount(BigInt(q.out)),minimum:formatAmount(BigInt(minimum)),fee:formatAmount(BigInt(q.fee)),expiresAt:Math.min(now+20,amm.endTs.toNumber())};
}
export type Quote=Awaited<ReturnType<typeof getQuote>>;
export async function trade(session:Session,quote:Quote) {
  if(Date.now()/1000>=quote.expiresAt) throw new Error('Quote expired. Refresh the quote.');
  const ctx=setup(true),market=new PublicKey(quote.market),signer=new PublicKey(session.address);
  const {amm}=await snapshot(ctx,market);
  const direction=quote.side==='yes'?'usdcToYes':'usdcToNo';
  const swap=await ctx.client.ix.swap({signer,market,direction,creatorAuthority:amm.authority,amountIn:parseAmount(quote.amount),minOutput:parseAmount(quote.minimum)});
  return submit(ctx.conn,session,[budget(),ataIx(signer,signer,amm.yesMint),ataIx(signer,signer,amm.noMint),swap]);
}
export async function attest(session:Session,address:string,evidence:string) {
  const url=new URL(evidence);
  if(url.protocol!=='https:'||url.username||url.password||/\s/.test(evidence)) throw new Error('Provide a public HTTPS evidence URL.');
  const ctx=setup(true),market=new PublicKey(address),{rule}=accountKeys(market,ctx.program);
  return submit(ctx.conn,session,[new TransactionInstruction({programId:ctx.program,keys:[meta(new PublicKey(session.address),false,true),meta(rule,true)],data:Buffer.concat([Buffer.from(discriminator.attest,'hex'),encodeString(evidence,192)])})]);
}
export async function settle(session:Session,address:string) {
  const ctx=setup(true),market=new PublicKey(address),{rule,authority}=accountKeys(market,ctx.program);
  return submit(ctx.conn,session,[budget(),new TransactionInstruction({programId:ctx.program,keys:[meta(rule,true),meta(authority),meta(pm),meta(market,true)],data:Buffer.from(discriminator.settle,'hex')})]);
}
async function settlePosition(session:Session,address:string,lp:boolean) {
  const ctx=setup(true),market=new PublicKey(address),signer=new PublicKey(session.address);
  const {amm}=await snapshot(ctx,market);
  if(!amm.resolved) throw new Error('This market has not settled.');
  const ixs=[budget(),ataIx(signer,signer,amm.yesMint),ataIx(signer,signer,amm.noMint),ataIx(signer,signer,mint)];
  if(lp) ixs.push(await ctx.client.ix.claimLpResiduals({signer,market}));
  else ixs.push(await ctx.client.ix.claimWinnings({signer,market}));
  return submit(ctx.conn,session,ixs);
}
export const claim=(session:Session,address:string)=>settlePosition(session,address,false);
export const recoverLiquidity=(session:Session,address:string)=>settlePosition(session,address,true);
