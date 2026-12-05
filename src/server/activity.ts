import bs58 from "bs58";

import { PM_PROGRAM as PREDICT, MOCK_USDC as MINT } from "../chain/rule";
export { PREDICT, MINT };
export const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SWAP = "f8c69e91e17587c8";
const INITIALIZE = "2323bdc19b30aacb";

export type Instruction = {
  programId: string;
  data?: string;
  accounts?: string[];
  stackHeight?: number;
  parsed?: {
    type: string;
    info: { source?: string; destination?: string; amount?: string };
  };
};
export type ParsedTransaction = {
  meta: {
    err: unknown;
    innerInstructions?: { index: number; instructions: Instruction[] }[] | null;
  } | null;
  transaction: { message: { instructions: Instruction[] } };
};
export type Trade = {
  ordinal: number;
  trader: string;
  volume: string;
  fees: string;
};

export function extractMarketActivity(market: string, tx: ParsedTransaction) {
  const trades: Trade[] = [];
  let created = false;
  if (!tx.meta) throw new Error("Missing finalized transaction metadata");
  if (tx.meta.err) return { created, trades };
  function inspect(ix: Instruction, children: Instruction[]) {
    if (ix.programId !== PREDICT || ix.accounts?.[1] !== market || !ix.data)
      return;
    const data = Buffer.from(bs58.decode(ix.data));
    const tag = data.subarray(0, 8).toString("hex");
    if (tag !== INITIALIZE && tag !== SWAP) return;
    if (ix.accounts[2] !== MINT) throw new Error("Unexpected collateral");
    if (tag === INITIALIZE) {
      created = true;
      return;
    }
    if (data.length !== 25 || data[8] > 5)
      throw new Error("Unrecognized swap layout");
    const [trader, , , , , vault, user, , , dao, creator] = ix.accounts;
    const buy = data[8] < 2;
    const collateral = data[8] < 4;
    const sender = buy ? user : vault;
    let backing = 0n,
      fees = 0n;
    for (const child of children) {
      if (child.programId !== TOKEN || child.parsed?.type !== "transfer")
        continue;
      const { source, destination, amount } = child.parsed.info;
      if (source !== sender) continue;
      if (!amount || !/^\d+$/.test(amount))
        throw new Error("Missing transfer amount");
      if (destination === (buy ? vault : user)) backing += BigInt(amount);
      else if (destination === dao || destination === creator)
        fees += BigInt(amount);
    }
    if (collateral && backing === 0n)
      throw new Error("Missing collateral transfers");
    // Gross buy input includes any creator fee retained by a creator trading.
    const volume = collateral
      ? buy
        ? data.readBigUInt64LE(9)
        : backing + fees
      : 0n;
    trades.push({
      ordinal: trades.length,
      trader,
      volume: volume.toString(),
      fees: fees.toString(),
    });
  }
  tx.transaction.message.instructions.forEach((ix, i) => {
    const inner =
      tx.meta!.innerInstructions?.find((x) => x.index === i)?.instructions ??
      [];
    inspect(
      ix,
      inner.filter((c) => c.stackHeight === 2 || c.stackHeight == null),
    );
    inner.forEach((c, j) => {
      if (c.programId !== PREDICT) return;
      if (!c.stackHeight) throw new Error("Missing CPI stack heights");
      const children: Instruction[] = [];
      for (const nested of inner.slice(j + 1)) {
        if (!nested.stackHeight || nested.stackHeight <= c.stackHeight) break;
        if (nested.stackHeight === c.stackHeight + 1) children.push(nested);
      }
      inspect(c, children);
    });
  });
  return { created, trades };
}
