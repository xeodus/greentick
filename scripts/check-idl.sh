#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p target
NO_DNA=1 "${ANCHOR_CLI:-anchor}" idl build --no-docs --out target/democall.idl.json -- --locked
diff -u config/resolver.idl.json target/democall.idl.json
