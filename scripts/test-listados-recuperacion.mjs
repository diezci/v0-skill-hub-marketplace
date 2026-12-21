import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
const paths={client:'components/mis-solicitudes.tsx',offers:'components/mis-ofertas.tsx',provider:'app/mis-trabajos/page.tsx'}
const names={client:'cargarDatos',offers:'cargarOfertas',provider:'loadTrabajos'}
function functionSource(kind){const file=ts.createSourceFile(paths[kind],fs.readFileSync(paths[kind],'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let found;function visit(n){if(ts.isFunctionDeclaration(n)&&n.name?.text===names[kind])found=n.getText(file);if(ts.isVariableDeclaration(n)&&n.name.getText(file)===names[kind])found='const '+names[kind]+' = '+n.initializer.getText(file);ts.forEachChild(n,visit)}visit(file);assert.ok(found);return ts.transpileModule(found,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText}
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return{promise,resolve,reject}}
function harness(kind){let implementation=async()=>({data:[]}),calls=0;const state={loading:false,error:false,refreshes:0,works:[{id:'known'}],offers:[{id:'known'}],requests:[{id:'known'}],lost:[],count:1,user:'actor'},version={current:0},inflight={current:false};const request=()=>{calls++;return implementation()};const box={console,Error,Promise,comprobarSesion:fn=>fn(),router:{refresh:()=>state.refreshes++},lecturaVersion:version,lecturaEnCurso:inflight,setLoading:x=>state.loading=x,setErrorCarga:x=>state.error=x,setTrabajos:x=>state.works=x,setSolicitudes:x=>state.requests=x,setOfertas:x=>state.offers=x,setPerdidas:x=>state.lost=x,setDisputasCount:x=>state.count=x,setCurrentUserId:x=>state.user=x,obtenerMisTrabajos:request,obtenerOfertasPorProfesional:request,obtenerSolicitudesPorUsuario:async()=>({data:[]}),obtenerMisDisputas:async()=>({data:[]}),createClient:()=>({auth:{getUser:async()=>({data:{user:{id:'actor'}},error:null})}}),esVisible:()=>true,esPerdida:()=>false};vm.createContext(box);vm.runInContext('let vigente=true,enCurso=false;'+functionSource(kind)+`;globalThis.run=${names[kind]};globalThis.invalidate=()=>{vigente=false;lecturaVersion.current++;lecturaEnCurso.current=false}`,box);return{state,run:(initial=true)=>box.run(initial),set:fn=>implementation=fn,invalidate:box.invalidate,calls:()=>calls}}
let checks=0;async function test(name,fn){await fn();checks++;console.log('PASS '+name)}
await test('client: only an expired session during polling triggers a server session check', async () => {
  const h = harness('client')
  h.set(async () => ({ error: 'Network error' }))
  await h.run(false)
  assert.equal(h.state.refreshes, 0)
  h.set(async () => ({ codigo: 'NO_AUTENTICADO', error: 'Unauthenticated' }))
  await h.run(false)
  assert.equal(h.state.refreshes, 1)
  assert.equal(h.state.requests[0].id, 'known')
  h.invalidate()
  await h.run(false)
  assert.equal(h.state.refreshes, 1)
})
for(const kind of Object.keys(paths)){
 await test(kind+': server error retains known rows, ends loading, and successful retry accepts a genuinely empty list',async()=>{const h=harness(kind);h.set(async()=>({error:'No autorizado temporal',data:[]}));await h.run();assert.equal(h.state.error,true);assert.equal(h.state.loading,false);assert.equal(h.state.works.length,1);assert.equal(h.state.offers.length,1);assert.equal(h.state.requests.length,1);h.set(async()=>({data:[]}));await h.run();assert.equal(h.state.error,false);assert.equal(h.state.loading,false);assert.equal(h.state[kind==='client'?'requests':kind==='offers'?'offers':'works'].length,0)})
 await test(kind+': rejected HTTP promise is an error, never absence',async()=>{const h=harness(kind);h.set(async()=>{throw Error('503')});await h.run();assert.equal(h.state.error,true);assert.equal(h.state.loading,false);assert.equal(h.state[kind==='client'?'requests':kind==='offers'?'offers':'works'][0].id,'known')})
 await test(kind+': response after cleanup cannot overwrite current data or error',async()=>{const h=harness(kind),d=deferred();h.set(()=>d.promise);const pending=h.run();await Promise.resolve();h.invalidate();d.resolve({data:[{id:'stale',profesional_id:'actor'}]});await pending;assert.equal(h.state[kind==='client'?'requests':kind==='offers'?'offers':'works'][0].id,'known');assert.equal(h.state.error,false)})
}
for(const kind of ['client','provider'])await test(kind+': slow initial read is not invalidated or duplicated by polling',async()=>{const h=harness(kind),d=deferred();h.set(()=>d.promise);const first=h.run(),second=h.run();await new Promise(setImmediate);assert.equal(h.calls(),1);d.resolve({data:[{id:'current',profesional_id:'actor'}]});await Promise.all([first,second]);assert.equal(h.state.works[0].id,'current');assert.equal(h.state.error,false)})
await test('offers: latest retry wins over an earlier late response',async()=>{const h=harness('offers'),a=deferred(),b=deferred();h.set(()=>a.promise);const first=h.run();h.set(()=>b.promise);const second=h.run();b.resolve({data:[{id:'current'}]});await second;a.resolve({data:[{id:'stale'}]});await first;assert.equal(h.state.offers[0].id,'current');assert.equal(h.state.loading,false)})
console.log(`${checks} asynchronous listing recovery regressions passed without network.`)
