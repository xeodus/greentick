import {mkdirSync,writeFileSync} from 'node:fs';
import {loadObservation} from '../evidence.ts';
import {applyReplay} from '../state.ts';
import {operatorReport,limits} from '../operator-report.ts';

const dir='public-dist/history';
mkdirSync(dir,{recursive:true});
const emit=(name,data)=>writeFileSync(dir+'/'+name+'.json',JSON.stringify(data));
const context={mode:'demo',health:null,stale:true,limits};
const incidents=[];
const activity=['irene','pump'].map(name=>{
  const o=loadObservation(undefined,name);
  const result=applyReplay(':memory:',o);
  const verified=operatorReport(o,result);
  if(result.incident){
    const incident={...result.incident,provenance:o.provenance,acknowledgedAt:null};
    incidents.push({...incident,verified});
    emit(incident.id,{...context,incident,evidence:[verified],verified});
  }
  return verified;
});
emit('overview',{...context,watchlist:activity[0].watchlist,activity,incidents,delivery:[],gaps:[]});
