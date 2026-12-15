/// <reference types="vite/client" />
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Report, Health } from '../pilot-store.ts';
import type { WatchlistState } from '../state.ts';
import { Reserves, wsol } from './Reserves.tsx';
import './style.css';
import {Demo,Invite} from './Demo.tsx';

type Incident = WatchlistState['incidents'][number] & {
  acknowledgedAt: number | null; provenance: string; verified?: Report | null;
};
type Context = { mode: 'demo' | 'live' | 'rehearsal'; limits: Report['limits']; health: Health | null; stale: boolean };
type Overview = Context & {
  watchlist: Report['watchlist']; activity: Report[]; incidents: Incident[];
  gaps: {start: number; end: number; reason: string}[]; delivery: {status: string; count: number}[];
};
export type Detail = Context & { incident: Incident; evidence: Report[]; verified: Report | null };
const hosted = import.meta.env.MODE === 'historical';
const interactive=hosted && import.meta.env.VITE_DEMO_UI==='1';
const demoRoute=interactive && location.pathname.startsWith('/demo');
const id = /^\/incidents\/([a-f0-9]{24})$/.exec(location.pathname)?.[1];
const settings = location.pathname === '/watchlists/irene';
const usd = (value?: string) => value ? Number(value).toLocaleString('en-US',{style:'currency',currency:'USD'}) : 'Unavailable';
const date = (time?: number | null) => time ? new Date(time*1000).toLocaleString('en-GB',{
  day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'UTC'
}).replace(',',' ·')+' UTC' : 'Unavailable';
const symbolOf = (list: Report['watchlist']) => list.name.split(/\s*[|/]\s*/)[0];
const origin = (item: Report) => item.provenance==='historical' ? 'Historical replay' :
  item.provenance==='synthetic' ? (item.decision==='recovered' ? 'Synthetic recovery' : 'Synthetic fixture') : 'Live investigation';
const titles = { coverage_failed:'Coverage failed', coverage_maintained:'No page', recovered:'Coverage recovered',
  unknown:'Evidence incomplete', below_materiality:'Below threshold', no_incident:'No open incident' };
const summary = (r: Report) => r.summary ?? {title:titles[r.decision],reason:r.reason};

const paths = {
  logo:'M2 12l6 6L22 4M11 19l3 3 8-8',
  send:'M3 10L21 3l-6 18-4-8-8-3ZM11 13 21 3',
  grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  layers:'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  filter:'M3 7h3m4 0h11M3 17h11m4 0h3M10 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M18 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  alert:'M12 3 1.8 21h20.4L12 3ZM12 10v4m0 3v.1',
  check:'M4 12l5 5L20 6', down:'M6 9l6 6 6-6', arrow:'M4 12h16m-6-6 6 6-6 6',
  history:'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l3 2', clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
};
function Icon({name}:{name:keyof typeof paths}) {
  return <svg aria-hidden="true" viewBox="0 0 24 24"><path d={paths[name]}/></svg>;
}

function Scan({view}:{view:Overview | Detail}) {
  if (view.mode==='rehearsal' || ('incident' in view && view.incident.provenance==='synthetic')) return <span className="source">Synthetic fixture</span>;
  if(view.mode==='demo') return <span className="source"><Icon name="history"/>Historical replay</span>;
  return <a className="source" href="/watchlists/irene"><Icon name="clock"/>
    {view.stale?'Scan overdue':view.health?.status==='complete'?'Scan complete':'Scan incomplete'}</a>;
}
function Ack({incident:i}:{incident:Incident}) {
  return <span className="ack">{i.acknowledgedAt != null ?
    <><Icon name="check"/>Acknowledged · {date(i.acknowledgedAt)}</> :
    i.status==='open' ? <><Icon name="clock"/>Awaiting acknowledgement</> : 'No acknowledgement recorded'}</span>;
}
function Tx({item,signature,label}:{item:Report;signature:string;label:string}) {
  return item.provenance==='synthetic' ? <span>{label} · Synthetic</span> :
    <a href={'https://solscan.io/tx/'+encodeURIComponent(signature)} target="_blank" rel="noreferrer">{label} ↗</a>;
}
function Sources({item}:{item:Report}) {
  return <div className="sources">
    <strong>{origin(item)} · {summary(item).title}</strong>
    {item.event && <div><time>{date(item.event.blockTime)}</time><Tx item={item} signature={item.event.signature} label="Withdrawal transaction"/></div>}
    {item.pools.map(p=>{
      const r=p.reserve??p.quoteFailure;
      return r && <div key={p.address}><time>{date(r.blockTime)}</time><span>
        <Tx item={item} signature={r.signature} label={p.name+' reserve'}/>
        {p.reserve && <small>{BigInt(p.reserve.tokenUnits).toLocaleString('en-US')} raw token units</small>}
        {p.quoteFailure && <small>{p.quoteFailure.policy} · <Tx item={item} signature={p.quoteFailure.laterTokenReference.signature} label="Later token reference"/></small>}
      </span></div>;
    })}
    {item.trade && <div><time>{date(item.trade.blockTime)}</time><Tx item={item} signature={item.trade.signature} label="Qualifying trade"/></div>}
    <div><time>{date(item.cutoff)}</time><span>Decision cutoff</span></div>
  </div>;
}

function Comparison({item,limits}:{item:Report;limits:Report['limits']}) {
  return <section className="comparison">
    <div className="split"><h2>Pool comparison</h2><time>Cutoff · {date(item.cutoff)}</time></div>
    <div className="rules">Policy requires at least <b>{limits.floor} WSOL</b>, a positive token balance and a qualifying trade within {limits.minutes} minutes.</div>
    <div className="matrix">
      <div className="columns labels"><span>Watched pool</span><span>WSOL reserve</span><span>Token balance</span><span>Trade evidence</span></div>
      {item.pools.map(p=>{
        const quote=p.quoteLamports;
        const below=quote!=null && BigInt(quote)<BigInt(limits.floor)*1000000000n;
        const positive=p.reserve && BigInt(p.reserve.tokenUnits)>0n;
        const passed=!!item.trade && item.coveredBy===p.address;
        const reserveFailed=below || positive===false;
        return <div className={passed?"columns pool qualifying":"columns pool"} key={p.address}>
          <div><strong>{p.name}</strong>{passed && <span className="qualifies">Meets policy</span>}<small>{item.event && (item.event.pool===p.address?'Withdrawal pool':'Alternate pool')}</small></div>
          <div className={below?'bad':passed?'good':''}><b>{quote==null?'Unverified':wsol(quote)+' WSOL'}</b>
            <small>{below?'Below minimum':quote!=null?'Meets minimum':'No verified balance'}</small></div>
          <div><small className="mobile">Token balance</small>{positive==null?'Unverified':positive?'Positive':'Zero'}</div>
          <div><small className="mobile">Trade evidence</small>{passed?<span className="good"><Icon name="check"/>Verified</span>:
            reserveFailed?'Not required':'Unverified'}</div>
        </div>;
      })}
    </div>
    {item.pools.some(p=>p.quoteFailure) && <p>Quote balance alone proves a shortfall. The two vaults changed separately.</p>}
  </section>;
}

function Coin({list}:{list:Report['watchlist']}) {
  const letter=symbolOf(list).at(0);
  return <span aria-hidden="true" className={'coin hue'+(list.mint.charCodeAt(0)%4)}>{letter}</span>;
}

function DecisionLog({view:v}:{view:Overview}) {
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState('all');
  const [expanded,setExpanded]=useState(false);
  const rows=v.activity.filter(r=>(filter==='all'||r.decision===filter) &&
    [r.watchlist.name,r.incident?.id,r.event?.signature,...r.pools.map(p=>p.name)].join(' ').toLowerCase().includes(query.toLowerCase().trim()));
  return <section className="log panel">
    <div className="loghead split"><h2>Decision log <span className="count">{rows.length}</span></h2>
      <button className="showFilters" aria-expanded={expanded} aria-controls="tools" onClick={()=>setExpanded(!expanded)}>
          <Icon name="search"/> {query||filter!=='all'?'Filtered':'Search & filter'}</button>
        <div className={expanded?'tools shown':'tools'} id="tools">
        <label><Icon name="search"/><input type="search" aria-label="Search decisions" placeholder="Search token or ID" value={query} onChange={e=>setQuery(e.target.value)}/></label>
        <label><Icon name="filter"/><select aria-label="Filter by verdict" value={filter} onChange={e=>setFilter(e.target.value)}>
          <option value="all">All verdicts</option>
          {Object.entries(titles).filter(([key])=>v.activity.some(r=>r.decision===key)).map(([key,label])=>
            <option value={key} key={key}>{label}</option>)}
        </select><Icon name="down"/></label>
      </div>
    </div>
    {(query||filter!=='all') && <div className="filtered">
      <span role="status">{rows.length} of {v.activity.length} decisions</span>
      <button onClick={()=>{setQuery('');setFilter('all');}}>Clear filters</button>
    </div>}
    <div className="rowhead logrow"><span>Token</span><span>Withdrawal</span><span>Verdict</span><span>Policy reason</span><span>Cutoff · UTC</span></div>
    {rows.map(item=>{
      const {title,reason}=summary(item);
      const state=item.decision==='coverage_failed'?'bad':item.decision==='unknown'?'warn':
        item.decision==='coverage_maintained'||item.decision==='recovered'?'good':'neutral';
      const queued=item.decision==='coverage_failed' && v.incidents.some(i=>i.status==='open' && i.verified?.event?.signature===item.event?.signature);
      return <details className={queued?'decision queued':'decision'} key={item.event?.signature??item.cutoff}
        onToggle={e=>{
          const row=e.currentTarget;
          if(e.target===row && row.open) row.scrollIntoView({block:'nearest'});
        }}>
        <summary className="logrow">
          <span className="asset"><Coin list={item.watchlist}/>{symbolOf(item.watchlist)}</span>
          <span className="number">{item.event?usd(item.event.volumeUsd):origin(item)}</span>
          <span className={'pill '+state}><Icon name={state==='good'?'check':state==='neutral'?'clock':'alert'}/>{title}</span>
          <span className="why">{reason}</span>
          <time>{date(item.cutoff).replace(' UTC','').replace(' · ','  ')}</time><Icon name="down"/>
        </summary>
        <div className="inside">
          {item.incident && <a href={'/incidents/'+item.incident.id}>Incident {item.incident.id} →</a>}
          <Comparison item={item} limits={v.limits}/>
          <details><summary>Timeline &amp; sources <Icon name="down"/></summary><Sources item={item}/></details>
        </div>
      </details>;
    })}
    {!rows.length && <p className="empty">{v.activity.length?'No matching decisions':'No decisions recorded'}</p>}
  </section>;
}

function Focus({incident:i,verified:r,detail=false}:{incident:Incident;verified?:Report|null;detail?:boolean}) {
  const open=i.status==='open';
  const Heading=detail?'h1':'h2';
  const title=r?summary(r).title:open?'Coverage failed':'Coverage recovered';
  const reason=r?summary(r).reason:open?i.openingReason:'Fresh coverage evidence resolved this incident.';
  return <section className={'panel focus '+(open?'failed':'resolved')}>
    <div className="split">
      <div className="asset">{r && <><Coin list={r.watchlist}/>{symbolOf(r.watchlist)}</>}
        <span className="state pill"><i/>{open?'Open incident':'Resolved'}</span></div>
      <Ack incident={i}/>
    </div>
    <Heading><Icon name={open?'alert':'check'}/>{title}</Heading><p>{reason}</p>
    <div className="facts">
      <div><small>Withdrawal</small><strong>{usd(i.openingEvent.volumeUsd)}</strong></div>
      <div><small>{r?.provenance==='synthetic'?origin(r)+' · ':''}{r?'Last verified':'Opened'}</small>
        <time>{date(r?.cutoff??i.openedAt)}</time></div>
    </div>
    <div className="split foot">
      <code>Incident {i.id}</code>
      {!detail?<a className="action" href={'/incidents/'+i.id}>Review incident <Icon name="arrow"/></a>:
        open && !i.acknowledgedAt && i.provenance!=='historical' && <span>Acknowledge in Telegram</span>}
    </div>
  </section>;
}

function Policy({limits:l}:{limits:Context['limits']}) {
  return <details className="policy" onKeyDown={e=>{
    if(e.key==='Escape') e.currentTarget.open=false;
  }} onBlur={e=>{
    if(e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open=false;
  }}>
    <summary><Icon name="filter"/>Coverage policy <Icon name="down"/></summary>
    <div className="panel">
      <strong>When to act</strong>
      <p>After a withdrawal of {usd(String(l.minimum))} or more, check every watched pool after {l.minutes} minutes.</p>
      <p>One pool with at least {l.floor} WSOL, a positive token balance and a qualifying trade in that window is enough for coverage.</p>
      <p>Page only for confirmed failure across all watched pools. Acknowledgement records review. Only fresh recovery evidence closes an incident.</p>
    </div>
  </details>;
}

function Queue({view:v}:{view:Overview}) {
  const open=v.incidents.filter(i=>i.status==='open');
  const resolved=v.incidents.filter(i=>i.status==='resolved');
  return <>
    <div className="pagehead split"><div><h1>Liquidity monitor</h1><span className="total" data-active={open.length>0}><i/>{open.length} open</span></div><Policy limits={v.limits}/></div>
    {open.length?open.map(i=><div className="workspace dossier" key={i.id}>
      <Focus incident={i} verified={i.verified}/>
      {i.verified && <Reserves item={i.verified} floor={v.limits.floor}/>}
    </div>):<div className="empty panel quiet"><Icon name="layers"/><h2>No open incidents</h2></div>}
    {v.mode==='live' && <div className="scan"><span>Last complete scan · {date(v.health?.completeAt)}</span>
      <span>{v.health?.pending??0} pending</span>
      {!v.stale && v.health?.status==='complete' && v.health.quiet && <span>No eligible withdrawal observed</span>}
      {(v.stale||v.health?.status!=='complete') && <a className="warn" href="/watchlists/irene">Review scan status →</a>}</div>}
    <DecisionLog view={v}/>
    {interactive&&<Invite/>}
    {resolved.length>0 && <section className="list"><h2>Resolved incidents</h2>{resolved.map(i=>
      <a className="closed" key={i.id} href={'/incidents/'+i.id}>{usd(i.openingEvent.volumeUsd)} · {date(i.recovery?.resolvedAt)} <Ack incident={i}/> →</a>)}</section>}
  </>;
}

function Investigation({view:v}:{view:Detail}) {
  const {incident:i,verified:r,evidence}=v;
  const latest=evidence[0];
  return <>
    {!demoRoute&&<a className="back" href="/">← Liquidity monitor</a>}
    <div className="workspace dossier detail"><Focus incident={i} verified={r} detail/>
      {r && <Reserves item={r} floor={v.limits.floor}/>}</div>
    {v.stale && v.mode==='live' && <p className="warn">Scan overdue. Last complete scan · {date(v.health?.completeAt)}</p>}
    {latest?.decision==='unknown' && <p className="warn">Evidence incomplete · {latest.reason} Incident status unchanged.</p>}
    {r && <Comparison item={r} limits={v.limits}/>}
    <details className="timeline"><summary><Icon name="history"/>Timeline &amp; source transactions <Icon name="down"/></summary>
      <div className="sources"><div><time>{date(i.openedAt)}</time>
        {v.mode==='rehearsal'?'Opened at synthetic cutoff':'Incident opened'}</div>
        {i.acknowledgedAt && <div><time>{date(i.acknowledgedAt)}</time>
          {v.mode==='rehearsal'?'Telegram acknowledgement recorded':'Acknowledged'}</div>}
        {i.recovery && <div><time>{date(i.recovery.resolvedAt)}</time>
          {v.mode==='rehearsal'?'Resolved at synthetic cutoff':'Resolved'}</div>}</div>
      {evidence.map((item,n)=><Sources key={n} item={item}/>)}
    </details>
  </>;
}

function Watchlist({view:v}:{view:Overview}) {
  const lists=v.mode==='demo'?v.activity.map(a=>a.watchlist):[v.watchlist];
  return <>
    <div className="pagehead split"><h1>Watchlist health</h1><Policy limits={v.limits}/></div>
    <div className="workspace">
      <section className="panel configured">
        <h2><Icon name="layers"/> Watched pools</h2>
        {lists.map(l=><div className="group" key={l.mint}><strong className="asset"><Coin list={l}/>{l.name}</strong>
          {l.pools.map(p=><div key={p.address}><span>{p.name}</span><code>{p.address}</code></div>)}</div>)}
      </section>
      <section className="panel configured">
        <h2><Icon name="clock"/> Scan status</h2>
        <div className="group"><strong>{v.mode==='demo'?'Historical replays · Live scans disabled':
          v.mode==='rehearsal'?'Synthetic rehearsal · Live scans disabled':
          v.stale?'Scan overdue':v.health?.status==='complete'?'Scan complete':'Scan incomplete'}</strong>
          {v.mode==='live' && <p>Last complete scan · {date(v.health?.completeAt)} · {v.health?.pending??0} pending</p>}
        </div>
        <h2><Icon name="history"/> Monitoring gaps</h2><div className="group">{v.gaps.length?v.gaps.map((g,i)=><p key={i}>{date(g.start)} · {g.reason}</p>):'No recorded gaps.'}</div>
        <h2><Icon name="send"/> Telegram delivery</h2><div className="group">{v.mode==='demo'?'Delivery disabled for replays':v.delivery.map(d=>d.status+' '+d.count).join(' · ')||'No recorded deliveries.'}</div>
      </section>
    </div>
  </>;
}

function App() {
  const [view,setView]=useState<Overview|Detail>();
  const [error,setError]=useState(false);
  useEffect(()=>{
    if(demoRoute)return;
    const cancel=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const res=await fetch(hosted ? '/history/'+(id??'overview')+'.json' : id?'/api/incidents/'+id:'/api/overview',{signal:cancel.signal});
        if(!res.ok) throw Error();
        setView(await res.json());
        setError(false);
      } catch {if(!cancel.signal.aborted) setError(true);}
      if(!hosted && !cancel.signal.aborted) timer=setTimeout(refresh,15000);
    }
    void refresh();
    return ()=>{cancel.abort();clearTimeout(timer);};
  },[]);
  return <><header><div className="bar frame">
    <a className="brand" href="/"><Icon name="logo"/>GreenTick</a>
    <nav aria-label="Main"><a href="/" aria-current={!settings?'page':undefined}><Icon name="grid"/>Overview</a><a href="/watchlists/irene" aria-current={settings?'page':undefined}><Icon name="layers"/>Watchlist</a></nav>
    <div className="network"><span className="sol"><i/><i/><i/></span>Solana</div>
    {view && <Scan view={view}/>}
  </div></header>
  <main className="frame">
    {error && <p className="warn" role="alert">Unable to refresh. {view?'Showing the last saved evidence.':'Check your access or try again.'}</p>}
    {demoRoute?<Demo render={detail=><Investigation view={detail}/>}/>:view?('incident' in view?<Investigation view={view}/>:settings?<Watchlist view={view}/>:<Queue view={view}/>):
      !error && <p role="status">Loading decisions…</p>}
  </main>
  <footer className="frame">Data provided by <a href="https://www.coingecko.com/">CoinGecko</a> · On-chain data provided by <a href="https://www.geckoterminal.com/">GeckoTerminal</a> · Coverage applies only to watched pools. It does not measure executable depth.</footer></>;
}
createRoot(document.getElementById('root')!).render(<App/>);
