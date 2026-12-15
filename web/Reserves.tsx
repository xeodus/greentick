import { useState } from 'react';
import type { Report } from '../pilot-store.ts';

export function wsol(amount: string) {
  const raw = amount.padStart(10,'0');
  return BigInt(raw.slice(0,-9)).toLocaleString('en-US')+'.'+raw.slice(-9);
}

// Only an observed zero can mean a full shortfall. Avoid rounding tiny
// positive balances to zero or near-threshold deficits to "0% below".
function shortfall(balance: bigint, minimum: bigint) {
  if (balance >= minimum) return 'Meets reserve minimum';
  if (balance === 0n) return '100% below minimum';
  if (balance * 10000n < minimum) return 'Over 99.99% below minimum';
  const gap = minimum - balance;
  if (gap * 10000n < minimum) return 'Under 0.01% below minimum';
  return (Number(gap) / Number(minimum) * 100).toFixed(2)+'% below minimum';
}

export function Reserves({item,floor}:{item:Report;floor:number}) {
  const [raw,setRaw]=useState(false);
  const minimum=BigInt(floor)*1000000000n;
  const unit=raw?'lamports':'WSOL';
  return <section className="panel reserves" aria-label="Reserve coverage">
    <div className="split"><h2>{item.pools.some(p=>p.quoteLamports!=null && BigInt(p.quoteLamports)<minimum)
      ?'Reserve shortfall':'Reserve coverage'}</h2>
      <div className="toggle">{['WSOL','Lamports'].map((label,i)=>
        <button key={label} aria-pressed={raw===!!i} onClick={()=>setRaw(!!i)}>{label}</button>)}</div>
    </div>
    <div className="legend"><span>Minimum per pool <b>{raw?minimum.toLocaleString('en-US'):floor} {unit}</b></span></div>
    <div className="plots">
      {item.pools.map(p=>{
        const n=p.quoteLamports;
        const balance=n==null?null:BigInt(n);
        const low=balance!=null && balance<minimum;
        const deficit=low?Number(minimum-balance)/Number(minimum):0;
        return <div className="plot" key={p.address}>
          <div className="split"><strong>{p.name}</strong>
            <b>{n==null?'Unverified':(raw?BigInt(n).toLocaleString('en-US'):wsol(n))+' '+unit}</b></div>
          {balance==null?<small>No verified balance</small>:<>
            {low && <div className="meter" aria-hidden="true"><i style={{width:deficit*100+'%'}}/></div>}
            <small className={low?'bad':'good'}>{shortfall(balance,minimum)}</small>
          </>}
        </div>;
      })}
    </div>
  </section>;
}
