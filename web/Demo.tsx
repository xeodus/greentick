import {useEffect,useState,type ReactNode} from 'react';
import type {Detail} from './main.tsx';
import './demo.css';

type Run=Detail & {id:string;delivery:string;canRetry:boolean;retryAt:number};
type Session={connected:boolean;last?:string};
const labels:Record<string,string>={
  accepted:'Alert accepted by Telegram',pending:'Alert pending',sending:'Sending alert…',
  uncertain:'Delivery uncertain. Check Telegram. Sending again is blocked.',
  permanent_failure:'Alert unavailable. Check the bot connection or try again later.',
  retryable_failure:'Telegram asked us to wait. Retry after the time below.',
  cancelled:'Delivery cancelled'
};
async function api<T>(path:string,data?:object,signal?:AbortSignal):Promise<T>{
  const response=await fetch('/api/demo/'+path,{signal,cache:'no-store',...(data?{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)
  }:{})});
  const body=await response.json().catch(()=>null);
  if(!response.ok||!body)throw Error(body?.error??'Demo unavailable. Historical evidence remains available.');
  return body;
}
export function Invite(){
  const [available,setAvailable]=useState(false);
  useEffect(()=>{void api<{interactive:boolean}>('status').then(r=>setAvailable(r.interactive)).catch(()=>{})},[]);
  return available?<aside className="try">
    <span>Synthetic investigation · No wallet required</span>
    <a href="/demo">Try an alert in Telegram</a></aside>:null;
}
const target=/^\/demo\/incidents\/([a-f0-9]{24})$/.exec(location.pathname)?.[1];
export function Demo({render}:{render:(view:Detail)=>ReactNode}){
  const [session,setSession]=useState<Session>();
  const [run,setRun]=useState<Run>();
  const [link,setLink]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [retry,setRetry]=useState(false);
  const [code,setCode]=useState('');
  const [key,setKey]=useState(()=>crypto.randomUUID());
  async function act(fn:()=>Promise<void>){
    if(busy)return;
    setBusy(true);setError('');
    try{await fn()}catch(e){setError(e instanceof Error?e.message:'Please refresh and try again.')}
    finally{setBusy(false)}
  }
  function show(r:Run){
    setRun(r);
    history.replaceState(null,'','/demo/incidents/'+r.incident.id);
  }
  useEffect(()=>{void act(async()=>{
    if(target){
      const r=await api<Run>('incidents/'+target);
      setSession({connected:true});show(r);
    }else{
      const s=await api<Session>('session',{});
      setSession(s);
      if(s.last)show(await api<Run>('incidents/'+s.last));
    }
  })},[]);
  const active=run?.incident.id;
  const waiting=!!run&&!run.incident.acknowledgedAt&&['accepted','sending','pending'].includes(run.delivery);
  useEffect(()=>{
    if(!waiting||busy)return;
    let timer:ReturnType<typeof setTimeout>,count=0;
    const abort=new AbortController();
    async function refresh(){
      clearTimeout(timer);
      if(document.hidden||abort.signal.aborted)return;
      try{
        const r=await api<Run>('incidents/'+active,undefined,abort.signal);
        if(abort.signal.aborted)return;
        setRun(r);setError('');
      }catch{
        if(!abort.signal.aborted){setRun(undefined);setSession(undefined);setError('Refresh interrupted. Return to the original browser or reconnect.')}
        return;
      }
      if(++count<45)timer=setTimeout(refresh,count<15?2000:10000);
      else setError('Automatic refresh paused. Refresh to check the latest review.');
    }
    timer=setTimeout(refresh,2000);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{abort.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',refresh)};
  },[active,waiting,busy]);
  useEffect(()=>{
    setRetry(false);
    if(run?.canRetry){
      const t=setTimeout(()=>setRetry(true),Math.max(0,run.retryAt-Date.now()+100));
      return ()=>clearTimeout(t);
    }
  },[run?.canRetry,run?.retryAt]);
  const pair=()=>act(async()=>{
    setCode('');setLink((await api<{link:string}>('pair',{})).link);
  });
  const resolved=run?.incident.status==='resolved';
  return <>
    <a className="back" href="/">← Historical decisions</a>
    <section className="panel demo">
      <div className="split"><small>Synthetic investigation · Telegram</small>
      {session?.connected&&<button disabled={busy} className="plain" onClick={()=>act(async()=>{
        await api('disconnect',{});location.replace('/demo');
      })}>Disconnect</button>}</div>
      <h2>{!session?'Telegram demo':!session.connected?'Connect your private chat':!run?'Telegram connected':
        resolved?'Incident resolved':run.incident.acknowledgedAt?'Review saved · incident open':labels[run.delivery]}</h2>
      {error&&<p role="alert" className="warn">{error} <a href={location.pathname}>Refresh</a> · <a href="/demo">Start over</a></p>}
      {session&&!session.connected&&<>
        <p>Send a synthetic liquidity alert to your own account. No live scans. Access expires after 24 hours or when you disconnect.</p>
        {!link?<button disabled={busy} onClick={pair}>Connect Telegram</button>:<>
          <p><a href={link} target="_blank" rel="noreferrer">Open Telegram</a> and press Start. Enter the six digits here within five minutes. Keep the link and code private.</p>
          <form onSubmit={e=>{e.preventDefault();void act(async()=>{
            setSession(await api<Session>('confirm',{code}));setCode('');setLink('');
          })}}>
            <label>Confirmation code<input required inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" value={code} onChange={e=>setCode(e.target.value)}/></label>
            <button disabled={busy}>Confirm connection</button>
            <button type="button" className="plain" disabled={busy} onClick={pair}>New link</button>
          </form></>}
      </>}
      {session?.connected&&!run&&<>
        <p>Investigate a saved synthetic withdrawal. If coverage fails, GreenTick will send one alert to your connected chat.</p>
        <button disabled={busy} onClick={()=>act(async()=>show(await api<Run>('investigations',{key})))}>Run demo investigation</button>
      </>}
      {run&&<>
        {resolved?<button onClick={()=>{setRun(undefined);setKey(crypto.randomUUID());history.replaceState(null,'','/demo')}}>Start another example</button>:
          run.incident.acknowledgedAt?<><p>Review recorded. Apply synthetic evidence to check whether coverage has returned.</p>
          <button disabled={busy} onClick={()=>act(async()=>show(await api<Run>('incidents/'+active+'/recover',{})))}>Run synthetic recovery</button></>:
          run.delivery==='accepted'?<p>Tap Acknowledge in Telegram, then return here. Reviewing an alert leaves the incident open.</p>:null}
        {run.canRetry&&<button disabled={!retry||busy} onClick={()=>act(async()=>show(await api<Run>('deliveries/'+run.id+'/retry',{})))}>
          Retry delivery after {new Date(run.retryAt).toLocaleTimeString()}</button>}
      </>}
      {busy&&<span role="status">Working…</span>}
    </section>
    {run&&render(run)}
  </>;
}
