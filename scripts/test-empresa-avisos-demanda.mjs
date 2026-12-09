import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { prepararMatching, ids } from '../supabase/tests/fixtures/matching-candidatos.mjs'

let fixture
before(async () => { fixture = await prepararMatching() })
beforeEach(async () => {
  await fixture.db.exec('begin')
  await fixture.altaEmpresa()
})
afterEach(async () => { await fixture.db.exec('rollback') })
after(async () => { await fixture.db.close() })

const titular = [{ usuario_id: ids.titular, empresa_id: ids.empresa }]
const miembro = [{ usuario_id: ids.miembro, empresa_id: ids.empresa }]
test('la empresa verificada recibe un único representante aunque existan dos operadores sin perfil profesional', async () => {
  assert.deepEqual(await fixture.candidatos(), titular)
})

test('el titular elegible por ambas identidades aparece una sola vez, como empresa', async () => {
  await fixture.altaProfesional(ids.titular)
  assert.deepEqual(await fixture.candidatos(), titular)
})

test('permite presupuesto a convenir con un mínimo de interés en la empresa', async () => {
  await fixture.db.exec('update solicitudes set presupuesto_min = null, presupuesto_max = null; update empresas set presupuesto_min_interes = 50000, presupuesto_max_interes = null')
  assert.deepEqual(await fixture.candidatos(), titular)
})

for (const [motivo, cambio, args = []] of [
  ['categoría distinta', "update empresas set servicios = array['Pintura y decoración']"],
  ['provincia distinta', "update empresas set provincias = array['Bizkaia']"],
  ['importe inferior al mínimo', 'update empresas set presupuesto_min_interes = 2500'],
  ['importe superior al máximo', 'update empresas set presupuesto_max_interes = 900'],
  ['verificación pendiente', "update empresas set estado_verificacion = 'borrador'"],
  ['empresa no disponible', 'update empresas set disponible = false'],
  ['titular eliminado', 'update profiles set cuenta_eliminada = now() where id = $1', [ids.titular]],
  ['titular suspendido', 'insert into cuenta_restricciones values ($1, true)', [ids.titular]],
  ['empresa contratante', 'update solicitudes set empresa_id = $1', [ids.empresa]],
  ['cliente miembro activo', "insert into empresa_miembros values ($1, $2, 'miembro', 'activo', '{}')", [ids.empresa, ids.cliente]],
  ['autor miembro activo', "insert into empresa_miembros values ($1, $2, 'miembro', 'activo', '{}')", [ids.empresa, ids.actor]],
  ['oferta previa de la empresa', "insert into ofertas(solicitud_id, profesional_id, empresa_id, precio, tiempo_estimado, descripcion) values ($1, $2, $3, 1000, 1, 'Oferta previa')", [ids.solicitud, ids.miembro, ids.empresa]],
]) {
  test('excluye empresas por ' + motivo, async () => {
    await fixture.db.query(cambio, args)
    assert.deepEqual(await fixture.candidatos(), [])
  })
}

test('al faltar permiso del titular se elige un único operador autorizado y activo', async () => {
  await fixture.db.query("update empresa_miembros set permisos = '{}' where usuario_id = $1", [ids.titular])
  assert.deepEqual(await fixture.candidatos(), miembro)
  await fixture.db.query("update empresa_miembros set estado = 'revocado' where usuario_id = $1", [ids.miembro])
  assert.deepEqual(await fixture.candidatos(), [])
})

test('una cuenta eliminada, suspendida o sin permiso nunca representa a la empresa', async () => {
  await fixture.db.query("update empresa_miembros set permisos = '{}' where usuario_id = $1", [ids.titular])
  await fixture.db.query("update profiles set cuenta_eliminada = now() where id = $1", [ids.miembro])
  assert.deepEqual(await fixture.candidatos(), [])
  await fixture.db.query('update profiles set cuenta_eliminada = null where id = $1', [ids.miembro])
  await fixture.db.query('insert into cuenta_restricciones values ($1, true)', [ids.miembro])
  assert.deepEqual(await fixture.candidatos(), [])
  await fixture.db.exec("update cuenta_restricciones set suspendida = false; update empresa_miembros set permisos = '{}' ")
  assert.deepEqual(await fixture.candidatos(), [])
})

test('un profesional del equipo que contrata tampoco recibe la demanda a título personal', async () => {
  await fixture.altaProfesional(ids.miembro)
  await fixture.db.query('update solicitudes set empresa_id = $1', [ids.empresa])
  assert.deepEqual(await fixture.candidatos(), [])
})
