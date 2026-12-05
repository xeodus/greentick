import { getMetrics } from "../../../../../src/server/indexer";
import { isKey } from "../../../../../src/server/rpc";
export const dynamic = "force-dynamic";
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ rulePda: string }> },
) {
  const { rulePda } = await params;
  if (!isKey(rulePda))
    return Response.json({ error: "Invalid rule address" }, { status: 400 });
  let metrics = null;
  try {
    metrics = await getMetrics(rulePda);
  } catch {
    /* Database may be offline or unprovisioned. */
  }
  const result = metrics ?? {
    marketPda: null,
    asOfSlot: null,
    participants: null,
    trades: null,
    volumeRaw: null,
    feesRaw: null,
  };
  return Response.json(
    {
      cluster: "devnet",
      rulePda,
      decimals: 6,
      status: metrics ? "ready" : "unavailable",
      ...result,
    },
    {
      status: metrics ? 200 : 503,
      headers: { "Cache-Control": metrics ? "public,s-maxage=15" : "no-store" },
    },
  );
}
