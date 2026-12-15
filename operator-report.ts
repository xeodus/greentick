import { windowSeconds, type Observation } from './evidence.ts';
import type { Outcome } from './state.ts';

import { report } from './brief.ts';
import { materialUsd, quoteFloor } from './policy.ts';

export const limits = { floor: Number(quoteFloor) / 1e9, minimum: Number(materialUsd), minutes: windowSeconds / 60 };

function summarize({pools,event}: Observation, outcome: Outcome) {
  const titles = { coverage_failed: 'Coverage failed', coverage_maintained: 'No page', unknown: 'Evidence incomplete',
    recovered: 'Coverage recovered', below_materiality: 'Below threshold', no_incident: 'No open incident' };
  let reason = outcome.reason;
  if (outcome.decision === 'coverage_failed' && pools.every(p => {
    const amount = p.reserve?.quoteLamports ?? p.quoteFailure?.quoteLamports;
    return amount !== undefined && BigInt(amount) < quoteFloor;
  })) {
    const subject = pools.length === 1 ? 'The watched pool was' : pools.length === 2 ? 'Both watched pools were' : 'All watched pools were';
    reason = `${subject} below the ${limits.floor} WSOL minimum.`;
  }
  const cover = pools.find(p => p.address === outcome.coveredBy);
  if (outcome.decision === 'coverage_maintained' && cover) {
    reason = cover.address === event?.pool ? `${cover.name} still met policy after the withdrawal.` :
      `The alternate pool, ${cover.name}, met policy.`;
  }
  return { title: titles[outcome.decision], reason };
}

// Keep the operator handoff independent of the frozen CLI replay format.
export function operatorReport(input: Observation, outcome: Outcome) {
  const observation = outcome.receipt ? { ...input, ...outcome.receipt } : input;
  const item = report(input, outcome);
  const summary = summarize(observation, outcome);
  const source = item.provenance === 'historical' ? 'Historical replay' : item.provenance === 'synthetic' ?
    (item.decision === 'recovered' ? 'Synthetic recovery' : 'Synthetic fixture') : 'Live investigation';
  const event = item.event ?? item.incident?.openingEvent;
  const lines = [
    `${item.watchlist.name} · ${source}`,
    `${summary.title} · ${summary.reason}`,
  ];
  if (item.incident) lines.push(`Incident ${item.incident.id} · ${item.incident.status}`);
  if (event) {
    const amount = Number(event.volumeUsd).toLocaleString('en-US', {style:'currency', currency:'USD'});
    lines.push(`${amount} withdrawal · CoinGecko`);
    if (item.provenance !== 'synthetic') lines.push(`https://solscan.io/tx/${event.signature}`);
  }
  if (item.cutoff) lines.push('Cutoff ' + new Date(item.cutoff * 1000).toISOString());
  return { ...item, limits, summary, notification: lines.join('\n') };
}
