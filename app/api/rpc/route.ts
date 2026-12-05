import { clientParams, rpc } from "../../../src/server/rpc";

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin)
    return new Response(null, { status: 403 });
  if (!request.headers.get("content-type")?.includes("application/json"))
    return new Response(null, { status: 415 });
  // Stream with an explicit bound, including chunked requests lacking Content-Length.
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.length;
    if (size > 8192) {
      await reader.cancel();
      return new Response(null, { status: 413 });
    }
    chunks.push(part.value);
  }
  let id: string | number | null = null;
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (
      body.jsonrpc !== "2.0" ||
      !["string", "number"].includes(typeof body.id) ||
      typeof body.method !== "string" ||
      !Array.isArray(body.params ?? [])
    )
      throw new Error();
    id = body.id;
    const params = clientParams(body.method, body.params ?? []);
    try {
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: await rpc(body.method, params),
      });
    } catch {
      return Response.json({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32000,
          message: "Devnet request failed. Refresh and retry.",
        },
      });
    }
  } catch {
    return Response.json({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32602,
        message: "Unsupported request or invalid parameters",
      },
    });
  }
}
