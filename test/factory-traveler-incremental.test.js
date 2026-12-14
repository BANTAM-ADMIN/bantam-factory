import assert from 'node:assert/strict';
import test from 'node:test';
import { FactoryTraveler, auditFactoryTraveler } from '../src/factory/traveler.js';

function traveler(id) {
  return new FactoryTraveler({jobId:id, routeRef:'route:small', initialProductRevision:'tree:a'});
}
const start = {stationAttempt:'agent-1',stationRef:'station:agent@1',inputProductRevision:'tree:a'};
const finish = {...start,outputProductRevision:'tree:b',artifactRefs:[]};
delete finish.stationRef;
const release = {stationAttempt:'agent-1',productRevision:'tree:b'};
const gauge = {stationAttempt:'agent-1',gaugeRef:'gauge:tests',status:'pass',evidenceRefs:[]};

test('invalid appends leave audit state reusable at the original sequence', () => {
  const t = traveler('repair');
  function reject(type,payload,reason) {
    const snapshot = t.snapshot();
    assert.throws(()=>t.append(type,payload),reason);
    assert.deepEqual(t.events,snapshot);
    assert.equal(auditFactoryTraveler(t.events).eventCount,snapshot.length);
  }
  reject('station.started',{...start,inputProductRevision:'tree:b'},/unreleased/);
  t.append('station.started',start);
  reject('station.started',start,/duplicate/);
  reject('station.completed',{...finish,inputProductRevision:'tree:wrong'},/mismatch/);
  reject('gauge.result',gauge,/before station completion/);
  t.append('station.completed',finish);
  reject('station.released',release,/passing gauge/);
  t.append('gauge.result',gauge);
  reject('station.released',{...release,productRevision:'tree:c'},/mismatch/);
  t.append('station.released',release);
  reject('station.released',release,/twice/);
  t.append('job.released',{productRevision:'tree:b',evidenceRefs:[]});
  reject('station.started',{...start,stationAttempt:'late'},/terminal/);
  assert.equal(auditFactoryTraveler(t.events).terminal,true);
});

test('snapshots cannot poison new events or leak releases into another job', () => {
  const a = traveler('one'), b = traveler('two');
  a.append('station.started',start);
  const prior = a.events, id = prior[1].id;
  prior.shift();
  prior[0] = null;
  assert.equal(a.append('station.completed',finish).previous,id);
  a.append('gauge.result',gauge);
  a.append('station.released',release);
  assert.throws(()=>b.append('station.started',{...start,inputProductRevision:'tree:b'}), /unreleased/);
  const altered = structuredClone(a.events);
  altered[1].payload.inputProductRevision='tree:q';
  assert.throws(()=>auditFactoryTraveler(altered),/hash mismatch/);
  assert.throws(()=>auditFactoryTraveler(a.events.slice(1)),/sequence break/);
  assert.equal(auditFactoryTraveler(a.events).eventCount,5);
});
