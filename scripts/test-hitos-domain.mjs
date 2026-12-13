import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { validarFechasHitos, validarHitosSugeridos, validarPresupuestoHitos, validarPlanHitos, repartirComisionesHitos } from '../lib/hitos.ts'
import { PRECIO_MAX } from '../lib/precios.ts'
const stage = (cents) => ({id:randomUUID(),titulo:'Hito',descripcion:'',importe_centimos:cents,criterio_aceptacion:'Entrega comprobada',fecha_limite:'2027-02-20'})
test('known dates follow stage order, allow the last day and respect the requested deadline', () => {
  const limite = '2027-03-01'
  const fechas = (...dias) => dias.map(fecha_limite => ({ ...stage(100), fecha_limite }))
  assert.equal(validarPresupuestoHitos(fechas('2027-02-28', '', limite), 300, limite), null)
  assert.equal(validarPlanHitos(fechas(limite, limite), 200, limite), null)
  assert.match(validarPlanHitos(fechas(limite, '2027-03-02'), 200, limite), /fecha final/)
  assert.match(validarPresupuestoHitos(fechas('2027-03-02', ''), 200, limite), /fecha final/)
  assert.match(validarFechasHitos(fechas(limite, '', '2027-02-28')), /orden de las fases/)
  assert.equal(validarFechasHitos(fechas('', '2028-02-29'), null), null)
})
test('a published request allocates its exact maximum while dates and criteria remain optional', () => {
 const proposed = [101, 200].map(n => ({ ...stage(n), fecha_limite: '', criterio_aceptacion: '' }))
 assert.equal(validarPresupuestoHitos(proposed, 301), null)
 for (const total of [300, 302]) assert.match(validarPresupuestoHitos(proposed, total), /suma/)
 for (const total of [NaN, Infinity, null, undefined, -1, 0, 99, 301.1, PRECIO_MAX * 100 + 1]) {
   assert.match(validarPresupuestoHitos(proposed, total), /presupuesto máximo total/)
 }
 assert.equal(validarPresupuestoHitos([stage(PRECIO_MAX * 100 - 50), stage(50)], PRECIO_MAX * 100), null)
 assert.equal(validarPresupuestoHitos([stage(50), stage(50)], 100), null)
 assert.match(validarPresupuestoHitos([stage(49), stage(51)], 100), /mínimo/)
 assert.match(validarPresupuestoHitos([stage(100)], 100), /dos hitos/)
 assert.match(validarPresupuestoHitos([], 100), /dos hitos/)
 assert.match(validarPresupuestoHitos([{ ...proposed[0], importe_centimos: 100.1 }, proposed[1]], 300), /decimales/)
})
test('drafts admit optional amount, criteria and date; contractual plans do not', () => {
 const drafts=[{...stage(0),criterio_aceptacion:'',fecha_limite:''}]
 assert.equal(validarHitosSugeridos(drafts),null)
 assert.ok(validarPlanHitos(drafts,1))
 assert.ok(validarPlanHitos([stage(100)],100))
 assert.equal(validarPlanHitos([stage(100),stage(200)],300),null)
})
test('validate integer cents, actual calendar dates and unique stage IDs', () => {
 const valid=[stage(1),stage(2)]
 assert.ok(validarPlanHitos(valid,4))
 assert.ok(validarPlanHitos([valid[0],valid[0]],2))
 assert.ok(validarPlanHitos([{...valid[0],importe_centimos:0.1},valid[1]],2.1))
 assert.ok(validarPlanHitos([{...valid[0],fecha_limite:'2027-02-30'},valid[1]],3))
 assert.ok(validarHitosSugeridos(Array.from({length:21},()=>stage(1))))
})
test('minimum contract fee is allocated once and all cents balance', () => {
 const plan=[stage(100),stage(200),stage(700)]
 const result=repartirComisionesHitos(plan,200,200)
 assert.equal(result.reduce((a,h)=>a+h.comision_cliente_centimos,0),200)
 assert.equal(result.reduce((a,h)=>a+h.comision_proveedor_centimos,0),200)
 assert.deepEqual(result.map(h=>h.comision_proveedor_centimos),[20,40,140])
})
test('fractional allocations cannot make a tiny final stage negative', () => {
 for(let fee=0;fee<=3;fee++) {
  const result=repartirComisionesHitos([stage(1),stage(1),stage(1)],200,fee)
  assert.equal(result.reduce((a,h)=>a+h.comision_proveedor_centimos,0),fee)
  assert.ok(result.every(h=>h.comision_proveedor_centimos<=h.importe_centimos))
 }
})
test('remaining allocation supports a single unfunded stage', () => {
 const result=repartirComisionesHitos([stage(123)],17,11)
 assert.equal(result[0].comision_cliente_centimos,17)
 assert.equal(result[0].comision_proveedor_centimos,11)
 assert.throws(()=>repartirComisionesHitos([stage(1)],2,2),/comisiones/)
})
test('contractual stages require 50 cents, while suggestions remain optional', () => {
 assert.match(validarPlanHitos([stage(49),stage(51)],100),/mínimo de 0,50/)
 assert.equal(validarPlanHitos([stage(50),stage(50)],100),null)
 assert.equal(validarHitosSugeridos([stage(0)]),null)
})
test('Checkout maximum includes the allocated client fee and uses exact integer allocation', () => {
 assert.equal(validarPlanHitos([stage(90_909_090),stage(50)],90_909_140),null)
 assert.match(validarPlanHitos([stage(90_909_091),stage(50)],90_909_141),/999.999,99/)
 const result=repartirComisionesHitos([stage(900_000_001),stage(99_999_998)],99_999_999,99_999_999)
 assert.equal(result[0].comision_cliente_centimos,Number(99_999_999n*900_000_001n/999_999_999n))
})
