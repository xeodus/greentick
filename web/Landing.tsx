import {useEffect, useRef, useState} from 'react';
import {useDemoStatus} from './Demo.tsx';
import valley from './valley.jpg';
import './landing.css';

type Investigation = {token:string; amount:string; title:string; reason:string; decision:string; url:string};

function Wordmark(){
  return <span className="wordmark"><svg viewBox="0 0 32 32" aria-hidden="true">
    <path d="m5 16 6 6L23 10m-6 10 3 3 8-8"/>
  </svg>GreenTick</span>;
}

function Valley(){
  const [paused,setPaused]=useState(false);
  const [away,setAway]=useState(false);
  const scene=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const observer=new IntersectionObserver(([entry])=>setAway(!entry.isIntersecting));
    observer.observe(scene.current!);
    return ()=>observer.disconnect();
  },[]);
  return <>
    <div className="landscape" ref={scene} data-still={paused||away} aria-hidden="true">
      <img src={valley} fetchPriority="high" alt=""/>
      <div className="mist"/><div className="sunlight"/>
      <svg className="swifts" viewBox="0 0 160 60">
        <path d="M5 20q7 0 11 5 3-6 11-7M36 36q6 0 10 4 2-5 8-6M70 19q9 0 13 6 4-7 13-8M112 9q6 0 9 4 3-6 9-6"/>
      </svg>
    </div>
    <button className="motion-toggle" aria-label={paused?'Resume motion':'Pause motion'}
      onClick={()=>setPaused(!paused)}>
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d={paused?'M6 4v12l9-6Z':'M7 5v10m6-10v10'}/></svg>
    </button>
  </>;
}

export function Landing({cases,error}:{cases:Investigation[];error:boolean}){
  const [menu,setMenu]=useState(false);
  const toggle=useRef<HTMLButtonElement>(null);
  const available=useDemoStatus();
  useEffect(()=>{document.title='GreenTick · Liquidity monitoring for Solana'},[]);
  const demo=available ? <a className="alpine-button mint" href="/demo">
    <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M2 10 22 3l-5 18-6-6-4 3v-6zm5 2 9-4-5 7"/></svg>
    Try Telegram demo</a> : <span className="unavailable" role="status">
    {available===undefined?'Checking Telegram…':'Telegram demo unavailable'}</span>;
  return <div className="alpine" id="top">
    <header onKeyDown={e=>{if(e.key==='Escape'){setMenu(false);toggle.current?.focus()}}}
      onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setMenu(false)}}>
      <div className="rail topbar">
        <a href="#top" onClick={()=>setMenu(false)}><Wordmark/></a>
        <button ref={toggle} className="menu-toggle" aria-expanded={menu} aria-controls="sections"
          onClick={()=>setMenu(!menu)}>{menu?'Close':'Menu'}</button>
        <nav id="sections" aria-label="Sections" data-open={menu} onClick={()=>setMenu(false)}>
          <a href="#how">How it works</a><a href="#evidence">Evidence</a><a href="#telegram">Telegram</a>
        </nav>
        <a className="alpine-button console-link" href="/dashboard">Open dashboard <span aria-hidden="true">↗</span></a>
      </div>
    </header>
    <main>
      <section className="summit">
        <Valley/>
        <div className="rail summit-inner">
          <div className="signature"><Wordmark/><p>Autonomous liquidity monitoring for Solana.</p></div>
          <div className="intro">
            <h1>Liquidity moves.<br/>Know when to act.</h1>
            <div><p>GreenTick checks liquidity across pools after a withdrawal and alerts your team when coverage breaks.</p>
              <div className="actions">{demo}<a href="#evidence">See the evidence ↓</a></div>
            </div>
          </div>
        </div>
      </section>
      <div className="rail narrative">
        <section id="evidence">
          <small>Historical replays</small>
          <h2>Which withdrawal <em>triggered an alert?</em></h2>
          {error?<p role="alert">Saved evidence could not load. <a href="/">Reload the page</a></p>:
            !cases.length?<p role="status">Loading saved decisions…</p>:
            <div className="examples">{cases.map(item=><a href={item.url} key={item.url}>
              <span>{item.token} <strong>{item.amount}</strong></span>
              <div><b data-verdict={item.decision}>{item.title}</b><p>{item.reason}</p></div>
              <span className="inspect">Inspect <span aria-hidden="true">↗</span></span>
            </a>)}</div>}
          <p className="note">Two selected withdrawals from Solana. These decisions use saved evidence. No live scans run here.</p>
        </section>
        <section id="how">
          <small>How it works</small>
          <h2>What matters is <em>what remains.</em></h2>
          <ol>
            <li><h3>Find the withdrawal</h3><p>GreenTick checks CoinGecko for liquidity withdrawals of $25,000 or more and verifies the transaction on Solana.</p></li>
            <li><h3>Check each pool</h3><p>At five minutes, a pool needs at least 10 WSOL, a positive token balance and a qualifying trade since the withdrawal.</p></li>
            <li><h3>Decide whether to alert</h3><p>One qualifying pool is enough. GreenTick opens an incident only when every watched pool fails. Incomplete evidence leaves existing incidents open.</p></li>
          </ol>
        </section>
        <section id="telegram">
          <div><small>Interactive demo · Synthetic evidence</small>
            <h2>Take the next alert <em>in Telegram.</em></h2>
            <p>Connect your private chat, run a simulated withdrawal and acknowledge a real Telegram message. Then see how new evidence resolves the incident.</p>
            {demo}<p className="note">Read-only · No wallet required</p>
          </div>
          <div className="message"><Wordmark/><small>Example alert</small>
            <h3>Coverage failed</h3><p>No watched pool meets the coverage policy.</p>
            <hr/>Acknowledging records your review. The incident stays open until coverage recovers.
          </div>
        </section>
      </div>
    </main>
    <footer className="rail">Data provided by <a href="https://www.coingecko.com/">CoinGecko</a> · On-chain data provided by <a href="https://www.geckoterminal.com/">GeckoTerminal</a>
      <a href="https://github.com/xeodus/greentick">GitHub ↗</a><a href="#top">Back to top ↑</a>
    </footer>
  </div>;
}
