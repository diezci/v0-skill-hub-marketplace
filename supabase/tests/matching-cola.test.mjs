import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { prepararMatching, ids } from './fixtures/matching-candidatos.mjs'

let fixture, db, solicitud
before(async () => {
  fixture = await prepararMatching()
  db = fixture.db
  await db.exec('create schema auth; create table auth.users(id uuid default gen_random_uuid(), email text); alter table public.empresas add column email_contacto text')
  await db.exec(await readFile(new URL('../migrations/20261209160000_matching_solicitudes.sql', import.meta.url), 'utf8'))
})
beforeEach(async () => {
  await db.exec('begin')
  solicitud = await publicar()
})
afterEach(async () => { await db.exec('rollback') })
after(async () => { await db.close() })

async function publicar(estado = 'abierta') {
  const { rows } = await db.query(`insert into solicitudes(cliente_id, actor_usuario_id, categoria_id, titulo, descripcion, ubicacion, estado)
    select cliente_id, actor_usuario_id, categoria_id, titulo, descripcion, ubicacion, $1 from solicitudes where id=$2 returning id`, [estado, ids.solicitud])
  return rows[0].id
}
async function rpc(funcion, ...argumentos) {
  const parametros = argumentos.map((_, i) => '$' + (i + 1)).join(',')
  return (await db.query('select public.' + funcion + '(' + parametros + ') resultado', argumentos)).rows[0].resultado
}
async function preparar(fase, candidatos, turno, id = solicitud) {
  return rpc('matching_preparar', id, turno, fase, JSON.stringify(candidatos))
}
async function tomar(id = solicitud) { return rpc('matching_tomar', id) }
async function siguiente(turno, id = solicitud) { return rpc('matching_siguiente_envio', id, turno) }
async function confirmar(turno, envio, id = solicitud) { return rpc('matching_confirmar_envio', id, turno, envio.id) }
async function estado(id = solicitud) {
  return (await db.query('select estado from diime_private.matching_procesos where solicitud_id=$1', [id])).rows[0]?.estado
}
async function exigirError(fn, patron) {
  await db.exec('savepoint prueba_negativa')
  try { await assert.rejects(fn, patron) }
  finally { await db.exec('rollback to savepoint prueba_negativa; release savepoint prueba_negativa') }
}
const interno = (usuarioId, empresaId = null) => ({ usuarioId, empresaId })
const externo = (email) => ({
  email, fuenteUrl: 'https://' + email.split('@').at(-1) + '/contacto',
  evidencia: 'La web de esta empresa anuncia servicios de fontanería en Madrid.',
})
const contactoA = externo('taller@primero.test')
const contactoB = externo('hola@segundo.test')
const contactoC = externo('obras@tercero.test')

test('solo las nuevas solicitudes abiertas generan trabajo', async () => {
  assert.equal(await estado(ids.solicitud), undefined)
  assert.equal(await estado(await publicar('cancelada')), undefined)
  assert.equal(await estado(), 'pendiente')
})

test('tres proveedores internos impiden guardar externos y producen una sola notificación por persona', async () => {
  const usuarios = [ids.personal, ids.titular, ids.miembro]
  for (const id of usuarios) await fixture.altaProfesional(id)
  const { turno } = await tomar()
  const candidatos = [interno(ids.personal), ...usuarios.map(id => interno(id))]
  assert.equal(await preparar('internos', candidatos, turno), 3)
  assert.equal(await preparar('externos', [contactoA], turno), 3)
  const { rows } = await db.query('select usuario_id, tipo, link, metadata from notificaciones order by usuario_id')
  assert.deepEqual(rows.map(row => row.usuario_id).sort(), usuarios.toSorted())
  for (const row of rows) {
    assert.equal(row.tipo, 'demanda_nueva')
    assert.equal(new URL(row.link, 'https://example.test').searchParams.get('solicitud'), solicitud)
    assert.equal(row.metadata.titulo_trabajo, 'Reparación')
  }
  for (let i = 0; i < 3; i++) {
    const envio = await siguiente(turno)
    assert.equal(envio.email, null)
    await confirmar(turno, envio)
  }
  assert.equal(await siguiente(turno), null)
  await rpc('matching_cerrar', solicitud, turno, false)
  assert.equal(await estado(), 'terminado')
})

test('un proveedor y dos empresas externas ocupan tres plazas sin repetir correo ni dominio', async () => {
  await fixture.altaEmpresa()
  const { turno } = await tomar()
  assert.equal(await preparar('internos', [interno(ids.titular, ids.empresa), interno(ids.actor)], turno), 1)
  assert.equal(await preparar('externos', [contactoA, externo('otro@primero.test'), contactoB, contactoC], turno), 3)
  const destinos = []
  for (let i = 0; i < 3; i++) {
    const envio = await siguiente(turno)
    destinos.push(envio.email || envio.usuarioId)
    await confirmar(turno, envio)
  }
  assert.deepEqual(destinos.sort(), [ids.titular, contactoA.email, contactoB.email].sort())
  assert.equal(await siguiente(turno), null)
})

test('cero candidatos válidos termina sin entregas ni notificaciones', async () => {
  const { turno } = await tomar()
  assert.equal(await preparar('internos', [interno(ids.cliente), interno(ids.personal)], turno), 0)
  await db.query('insert into auth.users(email) values ($1)', [contactoA.email])
  assert.equal(await preparar('externos', [contactoA, externo(ids.titular + '@test.invalid'), { ...contactoB, evidencia: '' }], turno), 0)
  assert.equal(await siguiente(turno), null)
  assert.equal((await db.query('select 1 from notificaciones')).rows.length, 0)
  await rpc('matching_cerrar', solicitud, turno, false)
  assert.equal(await estado(), 'terminado')
})

test('cerrar la solicitud invalida el turno y evita entregar destinos pendientes', async () => {
  const { turno } = await tomar()
  await preparar('internos', [], turno)
  await preparar('externos', [contactoA], turno)
  await db.query("update solicitudes set estado='cerrada' where id=$1", [solicitud])
  assert.equal(await siguiente(turno), null)
  await exigirError(() => preparar('externos', [contactoB], turno), /Turno de matching no vigente/)
  await db.exec("update diime_private.matching_procesos set disponible=now()-interval '1 second'")
  assert.deepEqual(await tomar(), { omitido: true })
  assert.equal(await estado(), 'terminado')
})

for (const [motivo, cambio, id] of [
  ['cliente suspendido', 'insert into cuenta_restricciones values ($1, true)', ids.cliente],
  ['actor suspendido', 'insert into cuenta_restricciones values ($1, true)', ids.actor],
  ['cliente eliminado', 'update profiles set cuenta_eliminada=now() where id=$1', ids.cliente],
]) {
  test(motivo + ' impide tanto empezar la búsqueda como enviar un correo reservado', async () => {
    const { turno } = await tomar()
    await preparar('internos', [], turno)
    await preparar('externos', [contactoA], turno)
    const nueva = await publicar()
    await db.query(cambio, [id])
    assert.equal(await siguiente(turno), null)
    assert.deepEqual(await tomar(nueva), { omitido: true })
    assert.equal(await estado(nueva), 'terminado')
  })
}

test('editar la demanda durante el envío invalida el turno y recalcula solo las plazas disponibles', async () => {
  const { turno } = await tomar()
  await preparar('internos', [], turno)
  await preparar('externos', [contactoA, contactoB], turno)
  const incierto = await siguiente(turno)
  const sinIntento = [contactoA, contactoB].find(contacto => contacto.email !== incierto.email)
  await db.query("update solicitudes set descripcion='Reparar tubería de cobre' where id=$1", [solicitud])
  assert.equal(await siguiente(turno), null)
  await exigirError(() => confirmar(turno, incierto), /Turno de matching no vigente/)
  const nuevo = await tomar()
  assert.notEqual(nuevo.turno, turno)
  assert.equal(nuevo.internosListos, false)
  assert.equal(nuevo.externosListos, false)
  assert.match(nuevo.requisitos, /cobre/)
  assert.equal(await preparar('internos', [], nuevo.turno), 1)
  assert.equal(await preparar('externos', [externo(incierto.email), sinIntento, contactoC], nuevo.turno), 3)
  const enviados = []
  for (let i = 0; i < 2; i++) {
    const envio = await siguiente(nuevo.turno)
    enviados.push(envio.email)
    await confirmar(nuevo.turno, envio)
  }
  assert.deepEqual(enviados.sort(), [sinIntento.email, contactoC.email].sort())
  assert.equal(await siguiente(nuevo.turno), null)
  await rpc('matching_cerrar', solicitud, nuevo.turno, false)
  assert.equal(await estado(), 'revision')
})

test('reintentar conserva la selección, la notificación, el ID de entrega y el miembro al que se envía', async () => {
  await fixture.altaEmpresa()
  const { turno } = await tomar()
  assert.equal(await tomar(), null)
  await preparar('internos', [interno(ids.titular, ids.empresa)], turno)
  const incierto = await siguiente(turno)
  await rpc('matching_cerrar', solicitud, turno, true)
  assert.equal(await estado(), 'pendiente')
  assert.equal(await tomar(), null)
  await db.exec("update diime_private.matching_procesos set disponible=now()-interval '1 second'")
  const reintento = await tomar()
  assert.notEqual(reintento.turno, turno)
  assert.equal(reintento.internosListos, true)
  assert.equal(await siguiente(turno), null)
  await exigirError(() => confirmar(turno, incierto), /Turno de matching no vigente/)
  assert.equal(await preparar('internos', [], reintento.turno), 1)
  await preparar('externos', [], reintento.turno)
  assert.equal((await db.query('select 1 from notificaciones')).rows.length, 1)
  const repetido = await siguiente(reintento.turno)
  assert.equal(repetido.id, incierto.id)
  assert.equal(repetido.usuarioId, ids.titular)
  await confirmar(reintento.turno, repetido)
  assert.equal(await siguiente(reintento.turno), null)
  await rpc('matching_cerrar', solicitud, reintento.turno, false)
  assert.equal(await estado(), 'terminado')
})

test('una baja válida detiene entregas pendientes y futuras incluso al eliminar la primera solicitud', async () => {
  const { turno } = await tomar()
  await preparar('internos', [], turno)
  await preparar('externos', [contactoA], turno)
  const envio = await siguiente(turno)
  await rpc('baja_invitaciones_matching', ids.cliente)
  assert.equal((await siguiente(turno)).id, envio.id)
  await rpc('baja_invitaciones_matching', envio.tokenBaja)
  assert.equal(await siguiente(turno), null)
  await db.query('delete from solicitudes where id=$1', [solicitud])
  await db.exec("update diime_private.matching_contactos set ultimo_contacto=now()-interval '35 days'")
  const otra = await publicar()
  const segundo = await tomar(otra)
  await preparar('internos', [], segundo.turno, otra)
  assert.equal(await preparar('externos', [contactoA], segundo.turno, otra), 0)
})

test('un correo externo reservado no se vuelve a contactar en 30 días', async () => {
  const { turno } = await tomar()
  await preparar('internos', [], turno)
  await preparar('externos', [contactoA], turno)
  const solapada = await publicar()
  const segundo = await tomar(solapada)
  await preparar('internos', [], segundo.turno, solapada)
  assert.equal(await preparar('externos', [contactoA], segundo.turno, solapada), 0)
  const envio = await siguiente(turno)
  await confirmar(turno, envio)
  await rpc('matching_cerrar', solicitud, turno, false)
  for (const dias of [29, 31]) {
    const otra = await publicar()
    const otro = await tomar(otra)
    await db.query("update diime_private.matching_contactos set ultimo_contacto=now()-($1::int * interval '1 day')", [dias])
    await preparar('internos', [], otro.turno, otra)
    assert.equal(await preparar('externos', [contactoA], otro.turno, otra), dias === 29 ? 0 : 1)
  }
})

test('entregas ambiguas fuera de la ventana idempotente pasan a revisión sin otro intento', async () => {
  const { turno } = await tomar()
  await preparar('internos', [], turno)
  await preparar('externos', [contactoA], turno)
  const envio = await siguiente(turno)
  await db.query("update diime_private.matching_destinos set primer_intento=now()-interval '25 hours' where id=$1", [envio.id])
  assert.equal(await siguiente(turno), null)
  await rpc('matching_cerrar', solicitud, turno, false)
  assert.equal(await estado(), 'revision')
  assert.equal(await tomar(), null)
})

test('solo el servicio puede acceder a la cola mediante sus RPC', async () => {
  const { rows: funciones } = await db.query(`select oid::regprocedure::text as firma from pg_proc
    where pronamespace='public'::regnamespace and (proname like 'matching_%' or proname='baja_invitaciones_matching')`)
  assert.ok(funciones.length >= 7)
  for (const role of ['anon', 'authenticated', 'service_role']) {
    for (const { firma } of funciones) {
      const { rows } = await db.query("select has_function_privilege($1, $2, 'execute') permitido", [role, firma])
      assert.equal(rows[0].permitido, role === 'service_role', role + ': ' + firma)
    }
    const { rows } = await db.query(`select relname from pg_class where relnamespace='diime_private'::regnamespace
      and relkind='r' and relname like 'matching_%' and has_table_privilege($1,oid,'select, insert, update, delete')`, [role])
    assert.deepEqual(rows, [], role)
  }
  await db.exec('set local role service_role')
  assert.equal((await tomar()).id, solicitud)
})
