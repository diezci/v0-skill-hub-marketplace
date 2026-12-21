import fs from'node:fs';import vm from'node:vm';import ts from'typescript';import assert from'node:assert/strict';
const exports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync('lib/celebraciones-vigentes.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports});const{celebracionVigente}=exports;
let count=0;const job=(estado,pago,liquidacion_estado=null)=>({estado,transacciones_escrow:[{estado:pago,liquidacion_estado}]});
for(const[tipo,estado,pago]of[['pago_recibido','en_progreso','fondos_retenidos'],['trabajo_entregado','entregado','fondos_retenidos'],['pago_liberado','completado','completado'],['disputa_ganada','completado','completado'],['disputa_perdida','rechazado','reembolsado'],['disputa_resuelta','completado','completado']]){assert.equal(celebracionVigente(tipo,job(estado,pago,'completada')),true);assert.equal(celebracionVigente(tipo,null),false);count+=2;}
for(const[tipo,estado,pago,liquidacion]of[['pago_recibido','cancelado','reembolsado','completada'],['pago_recibido','en_disputa','disputa',null],['trabajo_entregado','entregado','liquidando','error'],['trabajo_entregado','completado','completado','completada'],['pago_liberado','completado','liquidando','error'],['disputa_resuelta','completado','reembolsado','error']]){assert.equal(celebracionVigente(tipo,job(estado,pago,liquidacion)),false);count++;}
assert.equal(celebracionVigente('pago_recibido',{estado:'en_progreso',transacciones_escrow:[]}),false);count++;
for (const [resultado, mostrar] of [['won', true], ['lost', false]]) {
  const liquidado = job('completado', 'completado', 'completada')
  liquidado.disputas = [{ origen: 'stripe', estado: 'resuelta', stripe_disputa_estado: resultado }]
  assert.equal(celebracionVigente('pago_liberado', liquidado), mostrar)
  count++
}
console.log(`${count} checks passed: current milestones visible; cancelled, disputed, failed and inaccessible jobs never invite obsolete actions.`);
