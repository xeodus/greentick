import { PublicKey, Transaction } from "@solana/web3.js";
import { PREDICT, TOKEN } from "./activity";

import deployment from "../../config/devnet.json";

const DEVNET = deployment.genesisHash;
const PUBLIC_DEVNET = deployment.rpc;
export function isKey(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 44) return false;
  try {
    return new PublicKey(value).toBase58() === value;
  } catch {
    return false;
  }
}
export function deployedProgram() {
  const id = process.env.NEXT_PUBLIC_GREENTICK_PROGRAM_ID;
  if (!isKey(id)) throw new Error("A deployed devnet program is required");
  return id;
}
let verified: { url: string; at: number } | undefined;
export async function rawRpc<T>(
  method: string,
  params: unknown[] = [],
  url = process.env.SOLANA_DEVNET_RPC_URL || PUBLIC_DEVNET,
): Promise<T> {
  const resp = await fetch(url, {
    method: "POST",
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!resp.ok) throw new Error("Devnet RPC unavailable");
  const body = await resp.json();
  if (body.error || !("result" in body))
    throw new Error("Devnet RPC rejected request");
  return body.result;
}
export async function rpc<T>(
  method: string,
  params: unknown[] = [],
): Promise<T> {
  const primary = process.env.SOLANA_DEVNET_RPC_URL || PUBLIC_DEVNET;
  const fallback = process.env.SOLANA_DEVNET_FALLBACK_RPC_URL || PUBLIC_DEVNET;
  const run = async (url: string) => {
    if (verified?.url !== url || Date.now() - verified.at > 60_000) {
      if ((await rawRpc("getGenesisHash", [], url)) !== DEVNET)
        throw new Error("Unexpected Solana cluster");
      verified = { url, at: Date.now() };
    }
    return rawRpc<T>(method, params, url);
  };
  try {
    return await run(primary);
  } catch (error) {
    if (primary === fallback || method === "sendTransaction" ||
        (error instanceof Error && error.message === "Unexpected Solana cluster")) throw error;
    return run(fallback);
  }
}
const programs = new Set([
  PREDICT,
  TOKEN,
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "ComputeBudget111111111111111111111111111111",
]);
export function validAppTransaction(
  wire: unknown,
  ruleProgram: string,
  requireSignatures: boolean,
) {
  if (
    typeof wire !== "string" ||
    wire.length > 1644 ||
    !/^[A-Za-z0-9+/]+=*$/.test(wire)
  )
    return false;
  try {
    const bytes = Buffer.from(wire, "base64");
    if (bytes.length > 1232) return false;
    const tx = Transaction.from(bytes);
    return (
      (!requireSignatures || tx.verifySignatures()) &&
      tx.instructions.some((i) =>
        [PREDICT, ruleProgram].includes(i.programId.toBase58()),
      ) &&
      tx.instructions.every(
        (i) =>
          i.programId.toBase58() === ruleProgram ||
          programs.has(i.programId.toBase58()),
      )
    );
  } catch {
    return false;
  }
}
export function clientParams(method: string, params: unknown[]) {
  const conf = { commitment: "confirmed" };
  switch (method) {
    case "getGenesisHash":
      return [];
    case "getLatestBlockhash":
    case "getSlot":
      return [conf];
    case "getBlockHeight":
      return [{ commitment: "finalized" }];
    case "getBalance":
    case "getTokenAccountBalance":
      if (isKey(params[0])) return [params[0], conf];
      break;
    case "getAccountInfo":
      if (isKey(params[0])) return [params[0], { ...conf, encoding: "base64" }];
      break;
    case "getMultipleAccounts":
      if (
        Array.isArray(params[0]) &&
        params[0].length <= 40 &&
        params[0].every(isKey)
      )
        return [params[0], { ...conf, encoding: "base64" }];
      break;
    case "getBlockTime":
      if (Number.isSafeInteger(params[0]) && Number(params[0]) >= 0)
        return [params[0]];
      break;
    case "getMinimumBalanceForRentExemption":
      if (
        Number.isSafeInteger(params[0]) &&
        Number(params[0]) >= 0 &&
        Number(params[0]) <= 16_384
      )
        return [params[0], conf];
      break;
    case "getSignatureStatuses":
      if (
        Array.isArray(params[0]) &&
        params[0].length <= 16 &&
        params[0].every(
          (x) =>
            typeof x === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(x),
        )
      )
        return [params[0], { searchTransactionHistory: true }];
      break;
    case "simulateTransaction":
      if (validAppTransaction(params[0], deployedProgram(), false))
        return [
          params[0],
          { encoding: "base64", sigVerify: false, commitment: "confirmed" },
        ];
      break;
    case "sendTransaction":
      if (validAppTransaction(params[0], deployedProgram(), true))
        return [
          params[0],
          {
            encoding: "base64",
            skipPreflight: false,
            preflightCommitment: "confirmed",
            maxRetries: 2,
          },
        ];
      break;
  }
  throw new Error("Unsupported request");
}
