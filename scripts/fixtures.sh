#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p target/fixtures
manifest() {
  node --input-type=module -e 'import fs from "node:fs"; console.log(JSON.parse(fs.readFileSync("config/devnet.json"))[process.argv[1]])' "$1"
}
for name in predict metadata; do
  path="target/fixtures/greentick-${name}.so"
  if [[ ! -f "$path" ]]; then
    NO_DNA=1 solana --url "$(manifest rpc)" program dump "$(manifest "$name")" "$path"
  fi
  printf '%s  %s\n' "$(manifest "${name}Sha256")" "$path" | shasum -a 256 -c
done
