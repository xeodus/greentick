import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Report, Health } from '../pilot-store.ts';
import type { WatchlistState } from '../state.ts';
import './style.css';

type Incident = WatchlistState['incidents'][number] & { acknowledgedAt: number | null; provenance: string };
type Overview = {
  mode: 'demo' | 'live';
  watchlist: Report['watchlist'];
  health: Health | null;
  stale: boolean;
  activity: Report[];
  incidents: Incident[];
  gaps: { start: number; end: number; reason: string }[];
  delivery: { status: string; count: number }[];
};
type Detail = { incident: Incident; evidence: Report[] };
const title = {
  coverage_failed: 'Coverage failed', coverage_maintained: 'Coverage maintained',
  unknown: 'Evidence incomplete', recovered: 'Coverage recovered',
  no_incident: 'No open incident', below_materiality: 'Below threshold',
};
const date = (time?: number | null) => time ? new Date(time * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : 'Unavailable';
const usd = (value?: string) => value ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(value)) : 'Unavailable';
const wsol = (value: string) => { const raw = value.padStart(10, '0'); return raw.slice(0,-9) + '.' + raw.slice(-9); };
function EvidenceLink({ signature, provenance, children }: {signature: string; provenance: string; children: string}) {
  return provenance === 'synthetic' ? <span>{signature}</span> :
    <a href={`https://solscan.io/tx/${encodeURIComponent(signature)}`} target="_blank" rel="noreferrer">{children} ↗</a>;
}
function Evidence({ item, expanded }: {item: Report; expanded?: boolean}) {
  return <details className="evidence" open={expanded}>
    <summary><span><strong>{title[item.decision]}</strong><small>{item.watchlist.name} · {date(item.cutoff)}</small></span>
      <span className={`pill ${item.decision}`}>{usd(item.event?.volumeUsd)}</span></summary>
    <div className="body">
      <p className="meta">{item.provenance === 'historical' ? 'Historical replay' : item.provenance === 'synthetic' ? 'Synthetic fixture' : 'Live investigation'}</p>
      <p>{item.reason}</p>
      {item.event && <p><EvidenceLink signature={item.event.signature} provenance={item.provenance}>Withdrawal transaction</EvidenceLink></p>}
      <div className="pools">{item.pools.map((pool) => <article key={pool.address}>
        <strong>{pool.name}</strong>
        <div className="amount">{pool.reserve ? `${wsol(pool.reserve.quoteLamports)} WSOL` : 'Reserves unverified'}</div>
        {pool.reserve && <small>{date(pool.reserve.blockTime)} · <EvidenceLink signature={pool.reserve.signature} provenance={item.provenance}>Reserve transaction</EvidenceLink></small>}
        {pool.tradeEvidence && <p>{pool.tradeEvidence}</p>}
        {pool.address === item.coveredBy && item.trade && <p><EvidenceLink signature={item.trade.signature} provenance={item.provenance}>Qualifying trade</EvidenceLink></p>}
      </article>)}</div>
    </div>
  </details>;
}

const incidentId = /^\/incidents\/([a-f0-9]{24})$/.exec(location.pathname)?.[1];
const watchlistPage = location.pathname === '/watchlists/irene';
function App() {
  const [view, setView] = useState<Overview | Detail>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const cancel = new AbortController();
    async function refresh() {
      try {
        const response = await fetch(incidentId ? `/api/incidents/${incidentId}` : '/api/overview', { signal: cancel.signal });
        if (!response.ok) throw new Error('Unavailable');
        setView(await response.json());
        setError(false);
      } catch { if (!cancel.signal.aborted) setError(true); }
    }
    void refresh();
    const interval = setInterval(refresh, 15_000);
    return () => { cancel.abort(); clearInterval(interval); };
  }, []);
  const overview = view && 'mode' in view ? view : null;
  const detail = view && 'incident' in view ? view : null;
  const healthLabel = overview?.mode === 'demo' ? 'Historical demo' : overview?.stale ? 'Monitor has not checked in' :
    overview?.health?.status === 'complete' ? 'Discovery current' : 'Discovery degraded';
  return <><header><div className="frame bar"><a className="brand" href="/">Green<span>Tick</span></a>
    <nav aria-label="Main navigation"><a href="/">Overview</a><a href="/watchlists/irene">Watchlist</a></nav>
    {overview && <span className="pill">{healthLabel}</span>}</div></header>
    <main className="frame">
      {error && <p role="alert" className="panel">The console could not refresh. Check the service and try again.</p>}
      {!view && !error && <p role="status">Loading GreenTick…</p>}
      {overview && <>
        <h1>{watchlistPage ? 'Watchlist health' : 'Liquidity on-call'}</h1>
        <p className="intro">{overview.mode === 'demo' ? 'Explore two verified historical withdrawal decisions.' :
          'Review incidents, verify the evidence and check when discovery last completed.'}</p>
        <section className="metrics" aria-label="Monitor summary">
          <div><small>Open incidents</small><strong>{overview.incidents.filter((item) => item.status === 'open').length}</strong></div>
          <div><small>Last complete scan</small><strong>{overview.mode === 'demo' ? 'Historical data' : date(overview.health?.completeAt)}</strong></div>
          <div><small>Pending investigations</small><strong>{overview.health?.pending ?? 0}</strong></div>
        </section>
        {watchlistPage ? <>
          <h2>{overview.watchlist.name}</h2>
          <div className="panel"><p>$25,000 materiality · 10 WSOL reserve floor · five-minute window</p>
            <ul>{overview.watchlist.pools.map(({name,address}) => <li key={address}>{name}<small>{address}</small></li>)}</ul>
          </div>
          <h2>Monitoring gaps</h2><div className="panel">{overview.gaps.length ? <ul>{overview.gaps.map(gap => <li key={`${gap.start}:${gap.end}`}>{date(gap.start)} · {gap.reason}</li>)}</ul> : 'No recorded gaps.'}</div>
          <h2>Telegram delivery</h2><div className="panel">{overview.delivery.map(item => `${item.status} ${item.count}`).join(' · ') || 'No recorded deliveries.'}</div>
        </> : <>
          <h2>Incidents</h2>
          {overview.incidents.length ? overview.incidents.map(item => <a className="panel incident" key={item.id} href={`/incidents/${item.id}`}>
            <span><strong>{usd(item.openingEvent.volumeUsd)} liquidity withdrawal</strong><small>{item.openingReason}</small></span>
            <span className={`pill ${item.status === 'open' ? 'coverage_failed' : 'recovered'}`}>{item.status}</span>
          </a>) : <p className="panel">No recorded incidents.</p>}
          <h2>Recent investigations</h2>
          {overview.activity.length ? overview.activity.map((item,i) => <Evidence key={i} item={item} />) : <p className="panel">No investigations recorded yet.</p>}
        </>}
      </>}
      {detail && <><a className="back" href="/">← Overview</a><h1>Incident investigation</h1>
        <div className="panel"><strong>{detail.incident.status === 'open' ? 'Open incident' : 'Resolved incident'}</strong>
          <p>{detail.incident.openingReason}</p><small>{date(detail.incident.openedAt)} · {detail.incident.provenance}</small>
          <p>{detail.incident.acknowledgedAt ? `Acknowledged ${date(detail.incident.acknowledgedAt)}` : 'Awaiting acknowledgement'}</p>
        </div><h2>Evidence timeline</h2>
        {detail.evidence.length ? detail.evidence.map((item,i) => <Evidence key={i} item={item} expanded />) :
          <p className="panel"><EvidenceLink signature={detail.incident.openingEvent.signature} provenance={detail.incident.provenance}>Opening withdrawal</EvidenceLink></p>}
      </>}
    </main><footer className="frame">Data provided by <a href="https://www.coingecko.com/">CoinGecko</a>. Coverage applies to watched pools and does not measure executable depth.</footer></>;
}

createRoot(document.getElementById('root')!).render(<App />);
