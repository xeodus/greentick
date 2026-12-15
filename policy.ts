import { windowSeconds, type Observation, type Pool } from './evidence.ts';

export const quoteFloor = 10_000_000_000n;
export const materialUsd = 25_000n;

export type Decision = {
  decision: 'unknown' | 'coverage_failed' | 'coverage_maintained' | 'recovered' | 'no_incident' | 'below_materiality';
  reason: string;
  coveredBy?: string;
  trade?: Pool['trades'][number];
};

function healthy(pool: Pool): boolean {
  return !!pool.reserve && BigInt(pool.reserve.quoteLamports) >= quoteFloor && BigInt(pool.reserve.tokenUnits) > 0n;
}

export function decide(observation: Observation, incidentOpenedAt: number | null): Decision {
  const { event, pools, cutoff, kind, reason } = observation;
  if (reason || cutoff === null) return { decision: 'unknown', reason: reason ?? 'Decision cutoff is unavailable.' };
  if (event && BigInt(event.volumeUsd.split('.')[0]) < materialUsd) {
    return { decision: 'below_materiality', reason: 'Withdrawal is below the $25,000 threshold.' };
  }
  if (kind === 'recovery' && incidentOpenedAt === null) {
    return { decision: 'no_incident', reason: 'No open incident for this watchlist.' };
  }

  if (kind === 'withdrawal' && (!event || !pools.length || pools.some(({ reserve, trades }) =>
      (reserve && (reserve.slot < event.slot || reserve.blockTime < event.blockTime ||
        (reserve.slot === event.slot && reserve.blockTime !== event.blockTime))) ||
      trades.some((trade) => trade.blockTime > event.blockTime && trade.blockTime <= cutoff && trade.slot <= event.slot)))) {
    return { decision: 'unknown', reason: 'Evidence ordering conflicts with the finalized withdrawal.' };
  }

  const earliest = kind === 'recovery' ? incidentOpenedAt! : event!.blockTime;
  for (const pool of pools) {
    if (!healthy(pool)) continue;
    const reserve = pool.reserve!;
    if (kind === 'recovery' && reserve.blockTime <= earliest) continue;
    const trade = pool.trades.find((item) => item.blockTime > earliest &&
      item.blockTime >= cutoff - windowSeconds && item.blockTime <= cutoff);
    if (trade) {
      return {
        decision: kind === 'recovery' ? 'recovered' : 'coverage_maintained',
        reason: `${pool.name} has at least 10 WSOL, a positive token reserve, and a qualifying trade in the five-minute window.`,
        coveredBy: pool.address,
        trade,
      };
    }
  }
  if (kind === 'withdrawal' && pools.every(({reserve, quoteFailure: q}) =>
      reserve ? BigInt(reserve.quoteLamports) < quoteFloor || BigInt(reserve.tokenUnits) === 0n :
      (q?.policy === 'quote-floor-v2' || (q?.policy === 'quote-floor-v2.1' &&
        q.order?.write.signature === q.signature && q.order.write.slot === q.slot)) && q.blockTime >= event!.blockTime && q.blockTime <= cutoff &&
      (q.slot > event!.slot || (q.slot === event!.slot && q.signature === event!.signature)) &&
      q.beforeWindow.blockTime < event!.blockTime && q.finalizedHead.blockTime > cutoff &&
      q.laterTokenReference.slot > q.slot && q.laterTokenReference.slot <= q.finalizedHead.slot &&
      q.laterTokenReference.blockTime >= q.blockTime && q.laterTokenReference.blockTime <= cutoff &&
      /^\d{1,20}$/.test(q.quoteLamports) && BigInt(q.quoteLamports) < quoteFloor)) {
    return { decision: 'coverage_failed',
      reason: 'Every watched pool fails the reserve policy of at least 10 WSOL and a positive launch-token balance.' };
  }
  return { decision: 'unknown', reason: 'Fresh reserve and trade evidence is insufficient for this decision.' };
}
