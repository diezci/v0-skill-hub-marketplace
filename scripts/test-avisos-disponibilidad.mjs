import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { prepararMatching, ids } from '../supabase/tests/fixtures/matching-candidatos.mjs'

let fixture
before(async () => { fixture = await prepararMatching() })
beforeEach(async () => {
  await fixture.db.exec('begin')
  await fixture.altaProfesional()
})
afterEach(async () => { await fixture.db.exec('rollback') })
after(async () => { await fixture.db.close() })

const elegible = [{ usuario_id: ids.personal, empresa_id: null }]
test('recupera un profesional disponible con la categoría y provincia de la solicitud', async () => {
  assert.deepEqual(await fixture.candidatos(), elegible)
  await fixture.db.query("update solicitudes set ubicacion = 'Alcalá de Henares, MADRID'")
  assert.deepEqual(await fixture.candidatos(), elegible)
})

for (const [motivo, cambio] of [
  ['no disponible', 'update profesionales set disponible = false'],
  ['disponibilidad antigua sin definir', 'update profesionales set disponible = null'],
  ['categoría distinta', "update profesionales set categorias_interes = array['Pintura y decoración']"],
  ['provincia distinta', "update profesionales set provincias_cobertura = array['Ceuta']"],
  ['sin provincia', "update profesionales set provincias_cobertura = '{}'"],
  ['presupuesto insuficiente', 'update profesionales set presupuesto_min_interes = 2001'],
  ['presupuesto excesivo', 'update profesionales set presupuesto_max_interes = 999'],
  ['perfil sin verificar', 'update profiles set verificado = false where id = $1'],
  ['cuenta eliminada', 'update profiles set cuenta_eliminada = now() where id = $1'],
  ['cuenta suspendida', 'insert into cuenta_restricciones values ($1, true)'],
  ['solicitud cerrada', "update solicitudes set estado = 'cerrada'"],
  ['oferta previa', "insert into ofertas(solicitud_id, profesional_id, precio, tiempo_estimado, descripcion) select id, $1, 1000, 1, 'Oferta previa' from solicitudes"],
]) {
  test('excluye ' + motivo, async () => {
    await fixture.db.query(cambio, cambio.includes('$1') ? [ids.personal] : [])
    assert.deepEqual(await fixture.candidatos(), [])
  })
}

test('ni el autor ni el cliente de una demanda pueden recibirla como profesional', async () => {
  await fixture.altaProfesional(ids.actor)
  await fixture.altaProfesional(ids.cliente)
  assert.deepEqual(await fixture.candidatos(), elegible)
})

test('permite presupuesto desconocido y respeta el máximo de demandas antiguas con una sola cifra', async () => {
  await fixture.db.exec('update solicitudes set presupuesto_min = 500, presupuesto_max = null; update profesionales set presupuesto_min_interes = 600')
  assert.deepEqual(await fixture.candidatos(), [])
  await fixture.db.exec('update solicitudes set presupuesto_min = null')
  assert.deepEqual(await fixture.candidatos(), elegible)
})

test('sólo service_role puede ejecutar la consulta privada de candidatos', async () => {
  for (const [role, permitido] of [['anon', false], ['authenticated', false], ['service_role', true]]) {
    const { rows } = await fixture.db.query("select has_function_privilege($1, 'public.matching_candidatos_demanda(uuid)', 'execute') permitido", [role])
    assert.equal(rows[0].permitido, permitido, role)
  }
  await fixture.db.exec('set local role service_role')
  assert.deepEqual(await fixture.candidatos(), elegible)
})
