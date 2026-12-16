import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {readOnlyGate} from '../lib/verdict-gate.mjs';
const source=readFileSync(new URL('../lib/index.js',import.meta.url),'utf8');
function toolExecute(name, gate) {
 const part=source.slice(source.indexOf('name: "'+name+'"'));
 const body=part.slice(part.indexOf('async execute('),part.indexOf(String.fromCharCode(10,9)+'};'));
 return vm.runInNewContext('({' + body + '})', {
  readLive:()=>({roles:{},warnings:[]}),roleReadGate:()=>gate,
  inferTags:()=>({implementation:1}),isDeepSeekPeak:()=>false,rankRoles:()=>({roles:[]}),
  pickEngineeringFallback:()=>null,pickAestheticReviewer:()=>null,
  reviewLedgerPath:()=>'/mock/ledger',mkdirSync:()=>{},dirname:()=>'/mock',appendFileSync:()=>{}
 }).execute;
}
for (const name of ['team_role/suggest','team_review/fallback']) {
 for (const serviceAvailable of [false,true]) test(name+' exposes '+(serviceAvailable?'identity':'degraded')+' gate',async()=>{
  const gate=readOnlyGate({serviceAvailable,role:'lead'});
  const value=await toolExecute(name,gate)({tags:{implementation:1},taskId:'probe'},{});
  assert.equal(value.ok,true);
  assert.equal(value.gate?.mode,serviceAvailable?'identity':'degraded');
  if(!serviceAvailable) assert.match(value.gate.reason,/unavailable/);
 });
}
