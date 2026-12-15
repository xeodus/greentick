import { useEffect, useState } from 'react';
import type { Report } from '../pilot-store.ts';
import type { Overview, Detail } from './main.tsx';
import { Demo, useDemoStatus } from './Demo.tsx';
import { date, usd, symbolOf, summary, Sources } from './presentation.tsx';
import { wsol } from './Reserves.tsx';
import './desk.css';

const dashboard = '/dashboard',
  policy = '/watchlists/irene';
const path = location.pathname;
const eventId = new URLSearchParams(location.search).get('event');
export function decisionUrl(r: Report) {
  if (r.incident) return '/incidents/' + r.incident.id;
  return r.event ? dashboard + '?event=' + encodeURIComponent(r.event.signature) : policy;
}
function Token({ item }: { item: Report }) {
  const name = symbolOf(item.watchlist);
  return (
    <span className="ticker">
      <span aria-hidden="true" className={name === 'PUMP' ? 'blue' : ''}>
        {name[0]}
      </span>
      {name}
    </span>
  );
}
function verdict(r: Report) {
  switch (r.decision) {
    case 'coverage_failed':
      return r.incident ? 'Incident opened' : 'Coverage failed';
    case 'coverage_maintained':
      return 'No alert needed';
    default:
      return summary(r).title;
  }
}
function Outcome({ item }: { item: Report }) {
  const good = ['recovered', 'coverage_maintained'].includes(item.decision);
  const bad = item.decision === 'coverage_failed';
  return (
    <span className={'outcome ' + (good ? 'met' : bad ? 'desk-failed' : '')}>
      <svg aria-hidden="true" viewBox="0 0 20 20">
        {good ? (
          <>
            <circle cx="10" cy="10" r="8.5" />
            <path d="m6 10 2.6 2.6L14 7" />
          </>
        ) : (
          <path d="M10 2 1 18h18ZM10 8v4m0 3v.1" />
        )}
      </svg>
      {verdict(item)}
    </span>
  );
}
function Policy({ item: r }: { item: Report }) {
  return (
    <p>
      One watched pool needs at least {r.limits.floor} WSOL, a positive token balance and a qualifying trade
      within {r.limits.minutes} minutes.
    </p>
  );
}
function Decisions({ view }: { view: Overview }) {
  const reports = view.activity.filter((r) => r.event);
  if (!reports.length) return <h1>No saved withdrawals</h1>;
  const count = new Set(reports.flatMap((r) => (r.incident ? [r.incident.id] : []))).size;
  return (
    <>
      <h1>
        {reports.length === 2 ? 'Two' : reports.length} withdrawal{reports.length !== 1 ? 's' : ''}.{' '}
        <em>{count === 1 ? 'One incident' : count + ' incidents'}.</em>
      </h1>
      <p className="intro">
        GreenTick checks what remains across watched pools{' '}
        {view.limits.minutes === 5 ? 'five' : view.limits.minutes} minutes after a withdrawal.
      </p>
      <div className="spread">
        {reports.map((r) => (
          <article key={r.event!.signature}>
            <div className="between">
              <Token item={r} />
              <time>{date(r.cutoff).split(' ·')[0]}</time>
            </div>
            <div className="figure">{usd(r.event!.volumeUsd)}</div>
            <Outcome item={r} />
            <p>{summary(r).reason}</p>
            <dl className="balances">
              <div>
                <dt>Watched pool</dt>
                <dd>WSOL at cutoff</dd>
              </div>
              {r.pools.map((p) => (
                <div key={p.address}>
                  <dt>{p.name}</dt>
                  <dd>{p.quoteLamports == null ? 'Unverified' : wsol(p.quoteLamports)}</dd>
                </div>
              ))}
            </dl>
            <a className="inspect" href={decisionUrl(r)}>
              Inspect {symbolOf(r.watchlist)} <span aria-hidden="true">→</span>
            </a>
          </article>
        ))}
      </div>
      <section className="between rule">
        <div>
          <h2>What qualifies a pool?</h2>
          <Policy item={reports[0]} />
        </div>
        <a className="inspect" href={policy}>
          View policy →
        </a>
      </section>
    </>
  );
}
function Evidence({ item: r, detail }: { item: Report; detail?: Detail }) {
  const [raw, setRaw] = useState(false);
  const incident = detail?.incident;
  const synthetic = r.provenance === 'synthetic';
  return (
    <>
      <section className="brief">
        <Token item={r} />
        {synthetic ? <h2>{verdict(r)}</h2> : <h1>{verdict(r)}</h1>}
        <p>{summary(r).reason}</p>
        <dl className="desk-facts">
          <div>
            <dt>Withdrawal</dt>
            <dd>{usd(incident?.openingEvent.volumeUsd ?? r.event?.volumeUsd)}</dd>
          </div>
          <div>
            <dt>{synthetic ? 'Synthetic cutoff' : 'Decision cutoff'}</dt>
            <dd>{date(r.cutoff)}</dd>
          </div>
          {incident && (
            <div>
              <dt>Incident</dt>
              <dd>{incident.id}</dd>
            </div>
          )}
          {incident?.acknowledgedAt && (
            <div>
              <dt>Acknowledged</dt>
              <dd>{date(incident.acknowledgedAt)}</dd>
            </div>
          )}
        </dl>
      </section>
      {detail?.evidence[0]?.decision === 'unknown' && (
        <p role="alert">
          Evidence incomplete. Incident status unchanged. Showing the last verified evidence.
        </p>
      )}
      <section className="rule">
        <div className="between">
          <h2>Pool evidence</h2>
          <button className="inspect" onClick={() => setRaw(!raw)}>
            Show {raw ? 'WSOL' : 'lamports'}
          </button>
        </div>
        <Policy item={r} />
        <div className="desk-reserves">
          {r.pools.map((p) => {
            const q = p.quoteLamports;
            const low = q != null && BigInt(q) < BigInt(r.limits.floor) * 1000000000n;
            const positive = p.reserve ? BigInt(p.reserve.tokenUnits) > 0n : null;
            const met = r.coveredBy === p.address && !!r.trade;
            return (
              <section key={p.address}>
                <h3>
                  {p.name}
                  {met && <small className="met">Meets policy</small>}
                  {r.event && (
                    <small>{p.address === r.event.pool ? 'Withdrawal pool' : 'Alternate pool'}</small>
                  )}
                </h3>
                <div>
                  <small>Reserve</small>
                  <code className={low ? 'desk-failed' : met ? 'met' : ''}>
                    {q == null
                      ? 'Unverified'
                      : raw
                        ? BigInt(q).toLocaleString('en-US') + ' lamports'
                        : wsol(q) + ' WSOL'}
                  </code>
                </div>
                <div>
                  <small>Token balance</small>
                  {positive === null ? 'Unverified' : positive ? 'Positive' : 'Zero'}
                </div>
                <div>
                  <small>Trade evidence</small>
                  {met ? 'Verified' : low || positive === false ? 'Not required' : 'Unverified'}
                </div>
              </section>
            );
          })}
        </div>
      </section>
      <details>
        <summary>Timeline &amp; source transactions</summary>
        {incident && <p>Opened · {date(incident.openedAt)}</p>}
        {incident?.recovery && <p>Resolved · {date(incident.recovery.resolvedAt)}</p>}
        {(detail?.evidence ?? [r]).map((report, i) => (
          <Sources key={i} item={report} />
        ))}
      </details>
    </>
  );
}
function Lists({ view }: { view: Overview }) {
  const lists = new Map<string, Report>();
  for (const r of view.activity)
    if (!lists.has(r.watchlist.mint) || (lists.get(r.watchlist.mint)?.cutoff ?? 0) < (r.cutoff ?? 0))
      lists.set(r.watchlist.mint, r);
  return (
    <>
      <h1>
        Watchlists <em>&amp; policy</em>
      </h1>
      <section className="rule">
        <h2>Coverage policy</h2>
        <p>
          Investigate withdrawals of {usd(String(view.limits.minimum))} or more. Each pool is assessed
          separately.
        </p>
        {view.activity[0] && <Policy item={view.activity[0]} />}
        <p>
          When the evidence cannot establish coverage or a breach, the result is unknown. Existing incidents
          stay open.
        </p>
      </section>
      {[...lists.values()].map((r) => (
        <section className="rule" key={r.watchlist.mint}>
          <div className="between">
            <Token item={r} />
            <a className="inspect" href={decisionUrl(r)}>
              Inspect {symbolOf(r.watchlist)} →
            </a>
          </div>
          <p>Last saved cutoff · {date(r.cutoff)}</p>
          <dl className="addresses">
            <div>
              <dt>Token mint</dt>
              <dd>{r.watchlist.mint}</dd>
            </div>
            {r.watchlist.pools.map((p) => (
              <div key={p.address}>
                <dt>{p.name}</dt>
                <dd>{p.address}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </>
  );
}
function Page({ view, error }: { view?: Overview | Detail; error: boolean }) {
  const unavailable = (
    <p role="alert">
      This decision is unavailable. <a href={dashboard}>All decisions</a>
    </p>
  );
  if (path === '/demo' || /^\/demo\/incidents\/[a-f0-9]{24}$/.test(path))
    return <Demo render={(d) => (d.verified ? <Evidence item={d.verified} detail={d} /> : unavailable)} />;
  if (path !== dashboard && path !== policy && !/^\/incidents\/[a-f0-9]{24}$/.test(path)) return unavailable;
  if (error)
    return (
      <p role="alert">
        Saved evidence could not load. <a href={location.href}>Try again</a> ·{' '}
        <a href={dashboard}>All decisions</a>
      </p>
    );
  if (!view) return <p role="status">Loading decisions…</p>;
  if ('activity' in view) {
    if (path === policy) return <Lists view={view} />;
    if (eventId === null) return <Decisions view={view} />;
  }
  const item = 'incident' in view ? view.verified : view.activity.find((r) => r.event?.signature === eventId);
  return item ? (
    <>
      <a className="inspect" href={dashboard}>
        ← All decisions
      </a>
      <Evidence item={item} detail={'incident' in view ? view : undefined} />
    </>
  ) : (
    unavailable
  );
}
export function Desk(props: { view?: Overview | Detail; error: boolean }) {
  const demo = path.startsWith('/demo'),
    watch = path === policy;
  const available = useDemoStatus();
  useEffect(() => {
    document.title = 'GreenTick · ' + (demo ? 'Telegram demo' : watch ? 'Watchlists' : 'Decisions');
  }, []);
  return (
    <div className="paper">
      <div className="desk">
        <header>
          <a className="word" href="/">
            <svg aria-hidden="true" viewBox="0 0 32 32">
              <path d="m5 16 6 6L23 10m-6 10 3 3 8-8" />
            </svg>
            GreenTick
          </a>
          <nav aria-label="Main">
            <a href={dashboard} aria-current={!demo && !watch ? 'page' : undefined}>
              Decisions
            </a>
            <a href={policy} aria-current={watch ? 'page' : undefined}>
              Watchlists
            </a>
          </nav>
          {demo || available ? (
            <a className="desk-action" aria-current={demo ? 'page' : undefined} href="/demo">
              <svg aria-hidden="true" viewBox="0 0 24 24">
                <path d="M2 10L22 3l-5 18-6-6-4 3v-6zm5 2 9-4-5 7" />
              </svg>
              Telegram demo
            </a>
          ) : (
            <small className="offline" role="status">
              {available === false ? 'Telegram unavailable' : 'Checking Telegram…'}
            </small>
          )}
        </header>
        <div className="between strip" role="region" aria-label="Network and mode">
          <span>◆　Solana　/　{demo ? 'Synthetic demo' : 'Historical replays'}</span>
          <span>Live scans off</span>
        </div>
        <main>
          <Page {...props} />
        </main>
        <footer>
          Data provided by <a href="https://www.coingecko.com/">CoinGecko</a> · On-chain data provided by{' '}
          <a href="https://www.geckoterminal.com/">GeckoTerminal</a>
          <p>Coverage applies only to watched pools. It does not measure executable depth.</p>
        </footer>
      </div>
    </div>
  );
}
