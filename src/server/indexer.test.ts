import test from "node:test";
import assert from "node:assert/strict";
import {
  extractMarketActivity,
  PREDICT,
  MINT,
  TOKEN,
  type Instruction,
} from "./activity";
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";

const market = PublicKey.default.toBase58();
const keys = [
  "user",
  market,
  MINT,
  "yes",
  "no",
  "vault",
  "collateral",
  "uy",
  "un",
  "dao",
  "creator",
  TOKEN,
];
function swap(direction: number, n: bigint) {
  const b = Buffer.alloc(25);
  b.set([248, 198, 158, 145, 225, 117, 135, 200, direction]);
  b.writeBigUInt64LE(n, 9);
  return { programId: PREDICT, accounts: keys, data: bs58.encode(b) };
}
const transfer = (source: string, destination: string, amount: string) => ({
  programId: TOKEN,
  stackHeight: 2,
  parsed: { type: "transfer", info: { source, destination, amount } },
});
function tx(
  instructions: Instruction[],
  inner: { index: number; instructions: Instruction[] }[] = [],
) {
  return {
    meta: { err: null, innerInstructions: inner },
    transaction: { message: { instructions } },
  };
}
test("counts verified USDC buy, sell and outcome-only swap independently", () => {
  const t = tx(
    [swap(0, 100n), swap(2, 250n), swap(4, 120n)],
    [
      {
        index: 0,
        instructions: [
          transfer("collateral", "vault", "98"),
          transfer("collateral", "dao", "1"),
          transfer("collateral", "creator", "1"),
        ],
      },
      {
        index: 1,
        instructions: [
          transfer("vault", "collateral", "490"),
          transfer("vault", "dao", "5"),
          transfer("vault", "creator", "5"),
        ],
      },
    ],
  );
  assert.deepEqual(
    extractMarketActivity(market, t).trades.map((x) => [
      x.trader,
      x.volume,
      x.fees,
    ]),
    [
      ["user", "100", "2"],
      ["user", "500", "10"],
      ["user", "0", "0"],
    ],
  );
});
test("counterfeit program instructions, failed transactions and unrelated markets do not count", () => {
  const s = swap(0, 100n);
  assert.equal(
    extractMarketActivity(
      market,
      tx([
        { ...s, programId: "wrong" },
        { ...s, accounts: ["u", "other"] },
      ]),
    ).trades.length,
    0,
  );
  assert.equal(
    extractMarketActivity(market, {
      ...tx([s]),
      meta: { err: "failed", innerInstructions: [] },
    }).trades.length,
    0,
  );
});
test("missing inner collateral movements cannot publish a zero-volume trade", () => {
  assert.throws(
    () => extractMarketActivity(market, tx([swap(2, 200n)])),
    /transfers/,
  );
});

import { scanPage } from "./indexer";
import { clientParams, rpc } from "./rpc";
const state = {
  rule: "rule",
  market,
  revision: "0",
  head: null,
  target_sig: null,
  target_slot: null,
  cursor_sig: null,
};
test("a missing finalized receipt or truncated initial history never advances the cursor", async () => {
  for (const withTx of [true, false])
    await assert.rejects(
      scanPage(state, async <T>(method: string) => {
        const result =
          method === "getSignaturesForAddress"
            ? [{ signature: "abc", slot: 8, err: null }]
            : withTx
              ? tx([])
              : null;
        return result as T;
      }),
      /history/,
    );
});
test("incremental scans stop at the indexed signature without counting it again", async () => {
  const r = await scanPage(
    { ...state, head: "indexed" },
    async <T>() => [{ signature: "indexed", slot: 99, err: null }] as T,
  );
  assert.equal(r.finished, true);
  assert.deepEqual(r.receipts, []);
});
test("cluster is verified before forwarding any downstream request", async (t) => {
  const calls: string[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, init: RequestInit) => {
      calls.push(JSON.parse(String(init.body)).method);
      return Response.json({ result: "wrong-cluster" });
    },
  );
  await assert.rejects(rpc("getSlot"), /cluster/);
  assert.deepEqual(calls, ["getGenesisHash"]);
});
test("client RPC rejects archive scans, unrestricted calls, invalid addresses and batches", () => {
  for (const method of [
    "getProgramAccounts",
    "requestAirdrop",
    "getTransaction",
    "getAccountInfo",
    "getMultipleAccounts",
  ])
    assert.throws(() => clientParams(method, []));
  assert.deepEqual(
    clientParams("getAccountInfo", [
      market,
      { commitment: "processed", encoding: "jsonParsed" },
    ]),
    [market, { encoding: "base64", commitment: "confirmed" }],
  );
});
import { Keypair, Transaction, TransactionInstruction } from "@solana/web3.js";
import { validAppTransaction } from "./rpc";
test("a supported unsigned simulation cannot be submitted as a signed transaction", () => {
  const signer = Keypair.generate();
  const rule = PublicKey.unique().toBase58();
  const txn = new Transaction({
    feePayer: signer.publicKey,
    recentBlockhash: PublicKey.unique().toBase58(),
  }).add(
    new TransactionInstruction({
      programId: new PublicKey(rule),
      keys: [],
      data: Buffer.from("test"),
    }),
  );
  const unsigned = txn
    .serialize({ requireAllSignatures: false, verifySignatures: false })
    .toString("base64");
  assert.equal(validAppTransaction(unsigned, rule, false), true);
  assert.equal(validAppTransaction(unsigned, rule, true), false);
  txn.sign(signer);
  const signed = txn.serialize().toString("base64");
  assert.equal(validAppTransaction(signed, rule, true), true);
  assert.equal(
    validAppTransaction(signed, PublicKey.unique().toBase58(), true),
    false,
  );
});
