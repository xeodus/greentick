import type { Observation } from './evidence.ts';
import type { Outcome } from './state.ts';

function brief(observation: Observation, outcome: Outcome): string {
  const labels = {
    coverage_failed: 'Act: watched coverage failed',
    coverage_maintained: outcome.coveredBy === observation.event?.pool ? 'No page: withdrawing pool retains coverage' : 'No page: alternate coverage observed',
    unknown: 'Unknown: evidence insufficient',
    recovered: 'Resolved: fresh coverage observed',
    below_materiality: 'Below the incident threshold',
    no_incident: 'No open incident',
  };
  const evidenceId = (signature: string) =>
    observation.provenance !== 'synthetic' ? `https://solscan.io/tx/${signature}` : signature;
  const { event, pools, cutoff, provenance, watchlist } = observation;
  const lines = [
    `${watchlist.name} | ${{ historical: 'Historical replay', live: 'Live investigation', synthetic: 'Synthetic fixture' }[provenance]}`,
    `${labels[outcome.decision]}. ${outcome.reason}`,
  ];
  if (cutoff !== null) lines.push(`Decision time ${new Date(cutoff * 1000).toISOString()}`);
  if (event) {
    const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(event.volumeUsd));
    lines.push(`CoinGecko withdrawal ${usd} at slot ${event.slot} | ${evidenceId(event.signature)}`);
  }
  for (const pool of pools) {
    if (pool.quoteFailure) {
      const q = pool.quoteFailure;
      const amount = q.quoteLamports.padStart(10,'0');
      lines.push(`${pool.name} ${pool.address} | ${amount.slice(0,-9)}.${amount.slice(-9)} WSOL below floor (${q.policy}) | ${new Date(q.blockTime*1000).toISOString()} | ${evidenceId(q.signature)}`);
      lines.push('  ' + pool.tradeEvidence);
    } else if (pool.reserve) {
      const lamports = pool.reserve.quoteLamports.padStart(10, '0');
      const wsol = `${lamports.slice(0, -9)}.${lamports.slice(-9)}`;
      lines.push(`${pool.name} ${pool.address} | ${wsol} WSOL observed at ${new Date(pool.reserve.blockTime * 1000).toISOString()} | slot ${pool.reserve.slot} | ${evidenceId(pool.reserve.signature)}`);
      const meetsReservePolicy = BigInt(pool.reserve.quoteLamports) >= 10_000_000_000n && BigInt(pool.reserve.tokenUnits) > 0n;
      const tradeStatus = pool.tradeEvidence ?? (pool.address === outcome.coveredBy ? 'Qualifying trade verified' :
        meetsReservePolicy ? 'No qualifying trade established' : 'Reserve evidence sufficient for pool failure');
      lines.push(`  ${meetsReservePolicy ? 'Reserve policy met' : 'Reserve policy failed'} | ${tradeStatus}`);
    } else {
      lines.push(`${pool.name} ${pool.address} | Reserves unverified`);
    }
  }
  if (outcome.trade) lines.push(`CoinGecko trade at slot ${outcome.trade.slot} | ${evidenceId(outcome.trade.signature)}`);
  if (outcome.incident) {
    const note = outcome.duplicate ? ' | event already recorded' : '';
    lines.push(`Incident ${outcome.incident.id} | ${outcome.incident.status}${note}`);
    if (!event) lines.push(`Incident opening withdrawal | ${evidenceId(outcome.incident.openingEvent.signature)}`);
  } else if (outcome.duplicate) {
    lines.push('Withdrawal already recorded');
  }
  lines.push('Data provided by CoinGecko | https://www.coingecko.com/');
  lines.push('Coverage applies to this watchlist. Observed balances do not establish executable depth.');
  return lines.join('\n');
}

export function report(input: Observation, outcome: Outcome) {
  const observation = outcome.receipt ? { ...input, ...outcome.receipt } : input;
  const { receipt, ...result } = outcome;
  return {
    provenance: observation.provenance, watchlist: observation.watchlist, cutoff: observation.cutoff,
    event: observation.event,
    pools: observation.pools.map(({ name, address, reserve, quoteFailure, tradeEvidence }) => ({
      name, address, quoteLamports: reserve?.quoteLamports ?? quoteFailure?.quoteLamports ?? null, reserve, quoteFailure, tradeEvidence,
    })),
    ...result, brief: brief(observation, outcome),
  };
}
