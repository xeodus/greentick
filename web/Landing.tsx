import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {useDemoStatus} from './Demo.tsx';
import horizon from './horizon.jpg';
import './landing.css';

type Investigation = {token:string; amount:string; title:string; reason:string; decision:string; url:string};

function Wordmark(){
  return <span className="wordmark"><svg viewBox="0 0 32 32" aria-hidden="true">
    <path d="m5 16 6 6L23 10m-6 10 3 3 8-8"/>
  </svg>GreenTick</span>;
}

// Only the texture runs on a clock. Scenery stays in place and fades at the
// same document offset in both directions, including restored scroll positions.
function useHorizon(caseCount:number){
  const main=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{
    const root=main.current!;
    const hero=root.querySelector<HTMLElement>('.summit')!;
    const intro=root.querySelector<HTMLElement>('.intro')!;
    const title=root.querySelector<HTMLElement>('.signature')!;
    const backdrop=root.querySelector<HTMLElement>('.landscape')!;
    const sections=root.querySelectorAll<HTMLElement>('.narrative>section, .examples a, #how li');
    const motion=matchMedia('(prefers-reduced-motion: no-preference)');
    const ramp=(v:number,start:number,end:number)=>{
      const t=Math.max(0,Math.min(1,(v-start)/(end-start)));
      return t*t*(3-2*t);
    };
    let frame=0;
    function draw(){
      frame=0;
      const height=hero.offsetHeight;
      const enabled=motion.matches && height<=innerHeight+1;
      hero.classList.toggle('pinned',enabled);

      // Sum layout offsets so the reveal never measures its own transform.
      const top=root.getBoundingClientRect().top;
      const progress=enabled ? -top/height : 0;
      const positions=Array.from(sections,el=>{
        let y=top;
        for(let node:HTMLElement|null=el;node&&node!==root;node=node.offsetParent as HTMLElement|null)
          y+=node.offsetTop;
        return y;
      });
      const remaining=document.documentElement.scrollHeight-innerHeight-scrollY;
      // Hidden controls must also leave keyboard navigation.
      intro.style.opacity=String(1-ramp(progress,.025,.32));
      intro.style.visibility=progress>=.32?'hidden':'visible';
      title.style.opacity=String(1-ramp(progress,.16,.54));
      backdrop.style.opacity=String(1-ramp(progress,.25,.88));
      backdrop.classList.toggle('still',progress>=.88);
      sections.forEach((el,i)=>{
        // Even on tall screens the final section must finish revealing.
        const amount=enabled?ramp(positions[i]/innerHeight,.68,1)*ramp(remaining,0,120):0;
        el.style.setProperty('--rise',amount.toFixed(4));
      });
    }
    function schedule(){if(!frame)frame=requestAnimationFrame(draw)}
    const observer=new ResizeObserver(schedule);
    observer.observe(root);
    observer.observe(hero);
    motion.addEventListener('change',schedule);
    window.addEventListener('resize',schedule);
    window.addEventListener('scroll',schedule,{passive:true});
    draw();
    return ()=>{
      observer.disconnect();
      motion.removeEventListener('change',schedule);
      window.removeEventListener('scroll',schedule);
      window.removeEventListener('resize',schedule);
      cancelAnimationFrame(frame);
    };
  },[caseCount]);
  return main;
}

export function Landing({cases,error}:{cases:Investigation[];error:boolean}){
  const main=useHorizon(cases.length);
  const [paused,setPaused]=useState(false);
  const [menu,setMenu]=useState(false);
  const toggle=useRef<HTMLButtonElement>(null);
  const available=useDemoStatus();
  useEffect(()=>{document.title='GreenTick · Liquidity monitoring for Solana'},[]);
  const demo=available ? <a className="alpine-button try-demo" href="/demo">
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
    <main ref={main}>
      <section className="summit">
        <div className="landscape" aria-hidden="true">
          <img src={horizon} fetchPriority="high" alt=""/>
          <div className="grain" data-paused={paused}/>
        </div>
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
      <button className="motion-toggle" onClick={()=>setPaused(!paused)}>{paused?'Resume motion':'Pause motion'}</button>
      <a href="https://github.com/xeodus/greentick">GitHub ↗</a><a href="#top">Back to top ↑</a>
    </footer>
  </div>;
}
