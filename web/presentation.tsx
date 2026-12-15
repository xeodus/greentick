import type { Report } from '../pilot-store.ts';
export const usd = (value?: string) =>
  value ? Number(value).toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : 'Unavailable';
export const date = (time?: number | null) =>
  time
    ? new Date(time * 1000)
        .toLocaleString('en-GB', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          timeZone: 'UTC',
        })
        .replace(',', ' ·') + ' UTC'
    : 'Unavailable';
export const symbolOf = (list: Report['watchlist']) => list.name.split(/\s*[|/]\s*/)[0];
export const origin = (item: Report) =>
  item.provenance === 'historical'
    ? 'Historical replay'
    : item.provenance === 'synthetic'
      ? item.decision === 'recovered'
        ? 'Synthetic recovery'
        : 'Synthetic fixture'
      : 'Live investigation';
export const titles = {
  coverage_failed: 'Coverage failed',
  coverage_maintained: 'No page',
  recovered: 'Coverage recovered',
  unknown: 'Evidence incomplete',
  below_materiality: 'Below threshold',
  no_incident: 'No open incident',
};
export const summary = (r: Report) => r.summary ?? { title: titles[r.decision], reason: r.reason };

function Tx({ item, signature, label }: { item: Report; signature: string; label: string }) {
  return item.provenance === 'synthetic' ? (
    <span>{label} · Synthetic</span>
  ) : (
    <a href={'https://solscan.io/tx/' + encodeURIComponent(signature)} target="_blank" rel="noreferrer">
      {label} ↗
    </a>
  );
}
export function Sources({ item }: { item: Report }) {
  return (
    <div className="sources">
      <strong>
        {origin(item)} · {summary(item).title}
      </strong>
      {item.event && (
        <div>
          <time>{date(item.event.blockTime)}</time>
          <Tx item={item} signature={item.event.signature} label="Withdrawal transaction" />
        </div>
      )}
      {item.pools.map((p) => {
        const r = p.reserve ?? p.quoteFailure;
        return (
          r && (
            <div key={p.address}>
              <time>{date(r.blockTime)}</time>
              <span>
                <Tx item={item} signature={r.signature} label={p.name + ' reserve'} />
                {p.reserve && (
                  <small>{BigInt(p.reserve.tokenUnits).toLocaleString('en-US')} raw token units</small>
                )}
                {p.quoteFailure && (
                  <small>
                    {p.quoteFailure.policy} ·{' '}
                    <Tx
                      item={item}
                      signature={p.quoteFailure.laterTokenReference.signature}
                      label="Later token reference"
                    />
                  </small>
                )}
              </span>
            </div>
          )
        );
      })}
      {item.trade && (
        <div>
          <time>{date(item.trade.blockTime)}</time>
          <Tx item={item} signature={item.trade.signature} label="Qualifying trade" />
        </div>
      )}
      <div>
        <time>{date(item.cutoff)}</time>
        <span>Decision cutoff</span>
      </div>
    </div>
  );
}
