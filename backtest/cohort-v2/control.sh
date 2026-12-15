#!/usr/bin/env bash
set -eu -o pipefail
set +x
cd "$(dirname "$0")/../.."
definition_file=$(mktemp -t greentick-backtest-control)
trap 'rm -f "$definition_file"' EXIT
sed '/^if /,$d' gate-1-covered-probe.sh > "$definition_file"
source "$definition_file"
pool=$(jq -r '.source | split("/pools/")[1] | split("/")[0]' gate-1-events.json)
sig=$(jq -r '.seed.tx_hash' gate-1-events.json)
event_page "$pool" "2026-10-16T00:00:00Z" "$sig" ""
event_page "$pool" "2026-10-16T00:00:00Z" "$sig" "&volume_in_usd_greater_than=24999.99"
