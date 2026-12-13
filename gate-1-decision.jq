# This check evaluates the captured IRENE case and injects two evidence faults.
def fresh_at($cutoff; $observed):
  (.transaction.blockTime <= $cutoff) and
  (.transaction.blockTime >= ($cutoff - 300)) and
  all(.history[];
    .closestBefore.blockTime < ($cutoff - 300) and
    .closestAfter.blockTime > $cutoff and
    ([.window[] | select(.err == null)][0].signature == $observed.signature));

def decide($event; $rpc; $cutoff; $prior):
  if $event == null then
    {decision: "unknown", reason: "event evidence unavailable", incident: $prior}
  elif $event.kind != "remove" or ($event.volume_in_usd | tonumber) < 25000 or
       $event.tx_hash != $rpc.pump.transaction.signature or
       $event.block_number != $rpc.pump.transaction.slot or
       $event.block_timestamp != $rpc.pump.transaction.time then
    {decision: "unknown", reason: "material withdrawal could not be corroborated", incident: $prior}
  elif any([$rpc.pump, $rpc.meteora][]; .transaction as $observed | (fresh_at($cutoff; $observed) | not)) then
    {decision: "unknown", reason: "reserve evidence is stale or does not cover the cutoff", incident: $prior}
  elif all([$rpc.pump, $rpc.meteora][]; .wsolLamports < 10000000000) then
    {decision: "coverage_failed", reason: "both watched pools below 10 WSOL", incident: "open"}
  else
    {decision: "unknown", reason: "this capture has no qualifying trade evidence", incident: $prior}
  end;

$rpc[0] as $chain |
$events[0].seed as $event |
($chain.cutoff | fromdateiso8601) as $cutoff |
{
  historical_replay: decide($event; $chain; $cutoff; "closed"),
  synthetic_fetch_failure: decide(null; $chain; $cutoff; "open"),
  synthetic_stale_replay: decide($event; $chain; $cutoff + 301; "open")
}
