import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { db, indexMarkets } from "../src/server/indexer";
async function main() {
  if (process.argv.includes("--migrate")) {
    const statements = readFileSync(resolve("src/server/schema.sql"), "utf8")
      .split(";")
      .map((x) => x.trim())
      .filter(Boolean);
    const sql = db();
    await sql.transaction(statements.map((s) => sql.query(s)));
    console.log("Index schema ready");
  } else await indexMarkets();
}
main().catch(() => {
  console.error(
    "Indexer failed. Check devnet, history retention and database configuration.",
  );
  process.exitCode = 1;
});
