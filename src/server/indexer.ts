import { createHash } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import {
  extractMarketActivity,
  type Trade,
  type ParsedTransaction,
} from "./activity";
import { deployedProgram, rpc } from "./rpc";

export function db() {
  if (!process.env.DATABASE_URL) throw new Error("Database unavailable");
  return neon(process.env.DATABASE_URL);
}
type Signature = { signature: string; slot: number; err: unknown };
type Progress = {
  rule: string;
  market: string;
  revision: string;
  head: string | null;
  target_sig: string | null;
  target_slot: string | null;
  cursor_sig: string | null;
};
type Receipt = Trade & { signature: string; slot: number };
export async function scanPage(state: Progress, read: typeof rpc = rpc) {
  const limit = 32;
  const page = await read<Signature[]>("getSignaturesForAddress", [
    state.market,
    {
      commitment: "finalized",
      limit,
      ...(state.cursor_sig ? { before: state.cursor_sig } : {}),
    },
  ]);
  const receipts: Receipt[] = [];
  let finished = false;
  for (const entry of page) {
    if (entry.signature === state.head) {
      finished = true;
      break;
    }
    if (entry.err) continue;
    const tx = await read<ParsedTransaction | null>("getTransaction", [
      entry.signature,
      {
        commitment: "finalized",
        encoding: "jsonParsed",
        maxSupportedTransactionVersion: 0,
      },
    ]);
    if (!tx) throw new Error("Finalized history unavailable");
    const parsed = extractMarketActivity(state.market, tx);
    receipts.push(
      ...parsed.trades.map((t) => ({
        ...t,
        slot: entry.slot,
        signature: entry.signature,
      })),
    );
    if (parsed.created && !state.head) {
      finished = true;
      break;
    }
  }
  // A truncated provider history must never turn an initial or incremental scan into a complete total.
  if (!finished && page.length < limit)
    throw new Error("Incomplete finalized market history");
  return {
    receipts,
    finished,
    target: state.target_sig ?? page[0].signature,
    slot: Number(state.target_slot ?? page[0].slot),
    cursor: finished ? null : page[page.length - 1].signature,
  };
}
export async function indexMarkets(
  sql = db(),
  read: typeof rpc = rpc,
  program = deployedProgram(),
) {
  const discriminator = createHash("sha256")
    .update("account:Milestone")
    .digest()
    .subarray(0, 8);
  const accounts = await read<
    { pubkey: string; account: { data: [string, string] } }[]
  >("getProgramAccounts", [
    program,
    {
      commitment: "finalized",
      encoding: "base64",
      filters: [{ memcmp: { offset: 0, bytes: bs58.encode(discriminator) } }],
      dataSlice: { offset: 0, length: 72 },
    },
  ]);
  const failures: string[] = [];
  for (const row of accounts) {
    try {
      const bytes = Buffer.from(row.account.data[0], "base64");
      if (bytes.length !== 72 || !bytes.subarray(0, 8).equals(discriminator))
        throw new Error("Invalid milestone");
      const rule = row.pubkey,
        market = new PublicKey(bytes.subarray(40, 72)).toBase58();
      await sql`INSERT INTO greentick_markets (rule,market) VALUES (${rule},${market}) ON CONFLICT DO NOTHING`;
      for (let n = 0; n < 4; n++) {
        const [state] =
          await sql`SELECT * FROM greentick_markets WHERE rule=${rule} AND market=${market}`;
        if (!state) throw new Error("Conflicting indexed rule");
        const p = await scanPage(state as Progress, read);
        const updated = await sql`WITH advanced AS (
          UPDATE greentick_markets SET revision=revision+1,
            cursor_sig=${p.cursor},target_sig=${p.finished ? null : p.target},
            target_slot=${p.finished ? null : p.slot},head=CASE WHEN ${p.finished} THEN ${p.target} ELSE head END,
            completed_slot=CASE WHEN ${p.finished} THEN ${p.slot} ELSE completed_slot END
          WHERE rule=${rule} AND revision=${state.revision} RETURNING rule
        ), saved AS (
          INSERT INTO greentick_trades(rule,signature,ordinal,slot,trader,volume,fees)
          SELECT a.rule,t.signature,t.ordinal,t.slot,t.trader,t.volume,t.fees
          FROM advanced a CROSS JOIN jsonb_to_recordset(${JSON.stringify(p.receipts)}::jsonb)
          AS t(signature text,ordinal int,slot bigint,trader text,volume numeric,fees numeric)
          ON CONFLICT DO NOTHING
        ) SELECT rule FROM advanced`;
        if (!updated.length || p.finished) break;
      }
    } catch (error) {
      failures.push(row.pubkey);
      console.error(
        "Market indexing deferred",
        row.pubkey,
        error instanceof Error ? error.message : "index error",
      );
    }
  }
  if (failures.length) throw new Error(`${failures.length} markets deferred`);
}
export async function getMetrics(rule: string, sql = db()) {
  const [r] =
    await sql`SELECT m.market,m.completed_slot,m.cursor_sig,COUNT(DISTINCT t.trader) AS participants,
    COUNT(t.signature) AS trades,COALESCE(sum(t.volume),0)::text AS volume, COALESCE(sum(t.fees),0)::text AS fees
    FROM greentick_markets m LEFT JOIN greentick_trades t ON t.rule=m.rule AND t.slot <= m.completed_slot WHERE m.rule=${rule}
    GROUP BY m.rule`;
  if (!r || r.completed_slot === null) return null;
  return {
    marketPda: String(r.market),
    asOfSlot: Number(r.completed_slot),
    participants: Number(r.participants),
    trades: Number(r.trades),
    volumeRaw: String(r.volume),
    feesRaw: String(r.fees),
  };
}
