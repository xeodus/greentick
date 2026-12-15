import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyReplay} from '../state.ts';
import {loadObservation} from '../evidence.ts';
import {transitionReplay,watchlistScope} from '../lifecycle.ts';
for(const name of ['irene','pump'])test('storage-free replay parity '+name,()=>{
 const o=loadObservation(undefined,name), state={events:[],incidents:[],lastApplied:null};
 const scope=watchlistScope(o.provenance,o.watchlist);
 assert.deepEqual(transitionReplay(state,o,scope).outcome,applyReplay(':memory:',o));
 assert.ok(transitionReplay(state,o,scope).outcome.duplicate);
 const prior=structuredClone(state);
 assert.equal(transitionReplay(state,{...o,reason:'missing'},scope).outcome.decision,'unknown');
 assert.deepEqual(state,prior);
});
