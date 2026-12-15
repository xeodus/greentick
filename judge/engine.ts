import {buildObservation, type Observation} from '../evidence.ts';
import {provider,materialSeeds,investigate} from '../live-evidence.ts';
import {operatorReport} from '../operator-report.ts';
import {transitionReplay,type WatchlistState} from '../lifecycle.ts';
import {providerFixture} from '../scripts/provider-fixture.mjs';
import {syntheticRecovery} from '../scripts/demo-fixtures.mjs';

export async function example(id:string,state:WatchlistState={events:[],incidents:[],lastApplied:null}){
  let observation:Observation;
  if(state.incidents.length){
    observation=buildObservation({...syntheticRecovery(),provenance:"synthetic",kind:"recovery"});
  }else{
    const fixture:{responses:Record<string,{body:unknown}>}=providerFixture();
    const api=provider(async(url,init)=>{
      const rpc=init?.method==='POST'?JSON.parse(String(init.body)):null;
      const key=rpc?JSON.stringify([rpc.method,...rpc.params]):url;
      const response=fixture.responses[key];
      return response?Response.json(response.body):Response.json(null,{status:404});
    },'fixture');
    const {seeds}=materialSeeds(await api.events());
    observation=await investigate(api,seeds[0],'synthetic');
  }
  const {outcome}=transitionReplay(state,observation,id);
  return {state,report:operatorReport(observation,outcome)};
}
