import deployment from "../../../config/devnet.json";
import { db } from "../../../src/server/indexer";
import { deployedProgram, rpc } from "../../../src/server/rpc";

async function checkProgram() {
  const { value } = await rpc<{ value: Array<{ executable: boolean } | null> }>(
    "getMultipleAccounts",
    [
      [deployedProgram(), deployment.predict, deployment.metadata],
      { commitment: "finalized", encoding: "base64", dataSlice: { offset: 0, length: 0 } },
    ],
  );
  return value.length === 3 && value.every((account) => account?.executable);
}

async function checkIndex() {
  const sql = db();
  await sql.transaction([
    sql`SELECT rule, completed_slot FROM greentick_markets LIMIT 0`,
    sql`SELECT signature, ordinal FROM greentick_trades LIMIT 0`,
  ]);
  return true;
}

export async function GET() {
  const [program, index] = await Promise.all([
    checkProgram().catch(() => false),
    checkIndex().catch(() => false),
  ]);
  const ready = program && index;
  return Response.json(
    { ready, cluster: deployment.cluster, checks: { program, index } },
    { status: ready ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
