#!/usr/bin/env bash
set -euo pipefail

rpc() {
  jq -nc --arg method "$1" --argjson params "$2" \
    '{jsonrpc: "2.0", id: 1, method: $method, params: $params}' |
    curl --disable -fsS --max-time 25 https://api.mainnet-beta.solana.com \
      -H 'Content-Type: application/json' --data-binary @- |
    jq -e 'if .error then error(.error.message) else .result | values end'
}

transaction() {
  local signature="$1" program="$2" pool="$3" wsol="$4" token="$5"
  local params
  params=$(jq -nc --arg sig "$signature" \
    '[$sig, {commitment: "finalized", encoding: "jsonParsed", maxSupportedTransactionVersion: 1}]')
  rpc getTransaction "$params" |
    jq -e --arg program "$program" --arg pool "$pool" --arg wsol "$wsol" --arg token "$token" '
      def balances($entries):
        .transaction.message.accountKeys as $keys |
        [$entries[] | $keys[.accountIndex].pubkey as $address |
          select($address == $wsol or $address == $token) |
          {address: $address, mint, owner, amount: .uiTokenAmount.amount, decimals: .uiTokenAmount.decimals}];
      select(.meta.err == null) |
      {signature: .transaction.signatures[0], slot, blockTime,
       time: (.blockTime | todateiso8601),
       instruction: ([.transaction.message.instructions[] | select(.programId == $program and
          (.accounts | index($pool)) and (.accounts | index($wsol)) and (.accounts | index($token)))][0]),
       logs: [.meta.logMessages[] | select(. == "Program log: Instruction: Withdraw" or . == "Program log: Instruction: Swap")],
       pre: balances(.meta.preTokenBalances), post: balances(.meta.postTokenBalances)} |
      select(.instruction != null and (.pre | length) == 2 and (.post | length) == 2)'
}

vault_history() {
  local params
  params=$(jq -nc --arg vault "$1" '[$vault, {limit: 1000, commitment: "finalized"}]')
  rpc getSignaturesForAddress "$params" |
    jq -e --arg vault "$1" --argjson start "$start" --argjson cutoff "$cutoff" '
      def entry: {signature, slot, blockTime, err};
      select(all(.[]; .blockTime != null and .confirmationStatus == "finalized")) |
      {vault: $vault,
       closestBefore: ([.[] | select(.blockTime < $start) | entry][0]),
       closestAfter: ([.[] | select(.blockTime > $cutoff) | entry][-1]),
       window: [.[] | select(.blockTime >= $start and .blockTime <= $cutoff) | entry]} |
      select(.closestBefore != null and .closestAfter != null)'
}

start=1792148006
cutoff=1792148306
seed=ya1EoX4PYj6vh3h5iVnqpXrs1K4tB2u1xsYadxU27kbKzGgfNihLgek1qSU68ws3o4VYsngpGFw4HNGqfbKaoVv
pump_pool=G9YxfMcZQiW7EmsU1Asxuomcm5iQrBDKpbozuTM2iwne
pump_wsol=CMQ5k599QUjyeBinkv7eNWozzQi2MHBv6hee4KF4kAJd
pump_token=AMDUxwUJvZBeKVC2n8Cef2mTBG4BE79RCeYgAWsjcKFB
meteora_swap=5MiP78cTad1yvLSUvLoF88v9q345G7cPmj88p7WjG9LfVAbCLmHW7vF2zWfUd4URgfMARDsJPaZAbjmAX2ttRKQs
meteora_pool=2pWrPpRDnKcG5Hd7VtPeWQ1X7VuDsAZx9DUWo92vE2Yf
meteora_wsol=FVEKvCaRw26ffpvGHFryz3pJH8RYRcXpUN7ndYcXJG5h
meteora_token=6KtzWpHjx2oKfN1yBcejprTner8Xyr2bhG5sHmLAJwcd

pump=$(transaction "$seed" pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA "$pump_pool" "$pump_wsol" "$pump_token")
meteora=$(transaction "$meteora_swap" cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG "$meteora_pool" "$meteora_wsol" "$meteora_token")
pump_wsol_history=$(vault_history "$pump_wsol")
pump_token_history=$(vault_history "$pump_token")
meteora_wsol_history=$(vault_history "$meteora_wsol")
meteora_token_history=$(vault_history "$meteora_token")

jq -nce --argjson cutoff "$cutoff" \
  --argjson pump "$pump" --argjson meteora "$meteora" \
  --argjson pumpWsol "$pump_wsol_history" --argjson pumpToken "$pump_token_history" \
  --argjson meteoraWsol "$meteora_wsol_history" --argjson meteoraToken "$meteora_token_history" '
  def latest($tx):
    ([.window[] | select(.err == null)][0].signature == $tx.signature);
  def wsol_lamports($tx; $history):
    $tx.post[] | select(.address == $history.vault and .decimals == 9 and
      .mint == "So11111111111111111111111111111111111111112") | .amount | tonumber;
  select($pump.slot == 457611113 and $pump.blockTime == ($cutoff - 300) and
    ($pump.logs | index("Program log: Instruction: Withdraw"))) |
  select(all($pump.pre[]; . as $before |
    any($pump.post[]; .address == $before.address and (.amount | tonumber) < ($before.amount | tonumber)))) |
  select(($pumpWsol | latest($pump)) and ($pumpToken | latest($pump)) and
    ($meteoraWsol | latest($meteora)) and ($meteoraToken | latest($meteora))) |
  {source: "https://api.mainnet-beta.solana.com", cutoff: ($cutoff | todateiso8601),
    pump: {transaction: $pump, history: [$pumpWsol, $pumpToken], wsolLamports: wsol_lamports($pump; $pumpWsol)},
    meteora: {transaction: $meteora, history: [$meteoraWsol, $meteoraToken], wsolLamports: wsol_lamports($meteora; $meteoraWsol)}} |
  select(.pump.wsolLamports < 10000000000 and .meteora.wsolLamports < 10000000000)'
