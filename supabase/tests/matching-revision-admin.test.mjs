import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { prepararMatching, ids } from './fixtures/matching-candidatos.mjs'

const migracion = (archivo) => readFile(new URL('../migrations/' + archivo, import.meta.url), 'utf8')
const ficha = (nombre) => ({
  nombre,
  email: 'contacto@' + nombre + '.test',
  fuenteUrl: 'https://' + nombre + '.test/contacto',
  evidencia: 'Empresa de fontanería con cobertura en Madrid y buzón comercial publicado.',
  asunto: 'Invitación para revisar una solicitud de fontanería en Madrid',
  cuerpo: 'Hay una solicitud de fontanería en Madrid compatible con los servicios de tu empresa. Puedes consultar los detalles de la solicitud en Diime.',
})
const candidatoA = ficha('fontaneria-uno')
const candidatoB = ficha('fontaneria-dos')
const candidatoC = ficha('fontaneria-tres')
const antiguoPendiente = ficha('antiguo-pendiente')
const antiguoIncierto = ficha('antiguo-incierto')
const antiguoEnviado = ficha('antiguo-enviado')
let db, fixture, solicitud, solicitudAntigua

async function rpc(funcion, ...parametros) {
  const posiciones = parametros.map((_, i) => '$' + (i + 1)).join(',')
  return (await db.query('select public.' + funcion + '(' + posiciones + ') valor', parametros)).rows[0].valor
}
async function publicar() {
  const { rows } = await db.query(`insert into solicitudes(cliente_id, actor_usuario_id, categoria_id, titulo, descripcion, ubicacion)
    select cliente_id, actor_usuario_id, categoria_id, titulo, descripcion, ubicacion from solicitudes where id=$1 returning id`, [ids.solicitud])
  return rows[0].id
}
const preparar = (id, turno, fase, candidatos) => rpc('matching_preparar', id, turno, fase, JSON.stringify(candidatos))
async function siguiente(turno, id = solicitud) { return rpc('matching_siguiente_envio', id, turno) }
async function crearPrivilegios() {
  await db.exec(`
    create schema auth;
    create table auth.users(id uuid default gen_random_uuid(), email text);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create function public.is_admin() returns boolean language sql stable security definer set search_path=public as $$
      select coalesce((select es_admin from public.profiles where id=auth.uid()), false)
    $$;
    grant usage on schema auth to anon, authenticated, service_role;
    alter table empresas add column email_contacto text;
  `)
  await db.query('update profiles set es_admin=true where id=$1', [ids.actor])
}
async function asumir(rol, usuario) {
  await db.exec('reset role')
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [usuario ?? ''])
  await db.exec('set role ' + rol)
}
async function errorEsperado(accion, mensaje) {
  await db.exec('savepoint prueba_negativa')
  try { await assert.rejects(accion, mensaje) }
  finally { await db.exec('rollback to savepoint prueba_negativa; release savepoint prueba_negativa') }
}
async function contador(id = solicitud, cliente = ids.cliente) {
  await asumir('authenticated', cliente)
  const { rows } = await db.query('select * from public.estado_matching_mis_solicitudes($1)', [[id]])
  await db.exec('reset role')
  return rows[0] ?? null
}
async function prepararActualizacion() {
  solicitudAntigua = await publicar()
  const { turno } = await rpc('matching_tomar', solicitudAntigua)
  await preparar(solicitudAntigua, turno, 'internos', [])
  await preparar(solicitudAntigua, turno, 'externos', [antiguoPendiente, antiguoIncierto, antiguoEnviado])
  // Las entregas en vuelo y confirmadas vienen de la versión desplegada antes
  // de que los candidatos externos requirieran una revisión administrativa.
  const primero = await siguiente(turno, solicitudAntigua)
  await rpc('matching_confirmar_envio', solicitudAntigua, turno, primero.id)
  const segundo = await siguiente(turno, solicitudAntigua)
  const pendiente = [antiguoPendiente.email, antiguoIncierto.email, antiguoEnviado.email].find(email => email !== primero.email && email !== segundo.email)
  return { enviado: primero.email, incierto: segundo.email, sinIntentar: pendiente }
}

let historicos
before(async () => {
  fixture = await prepararMatching()
  db = fixture.db
  await crearPrivilegios()
  await db.exec(await migracion('20261209160000_matching_solicitudes.sql'))
  await db.exec(await migracion('20261209160100_estado_matching_mis_solicitudes.sql'))
  historicos = await prepararActualizacion()
  await db.exec(await migracion('20261209160200_revision_invitaciones_matching.sql'))
})
beforeEach(async () => {
  await db.exec('begin')
  solicitud = await publicar()
})
afterEach(async () => { await db.exec('rollback; reset role') })
after(async () => { await db.close() })

async function comoAdmin() { await asumir('authenticated', ids.actor) }
async function comoServicio() { await asumir('service_role') }
async function contexto(id = solicitud) {
  await comoAdmin()
  const resultado = await rpc('admin_matching_contexto', id)
  await db.exec('reset role')
  return resultado
}
async function seleccionar(candidatos = [candidatoA], internos = []) {
  const { turno } = await rpc('matching_tomar', solicitud)
  await preparar(solicitud, turno, 'internos', internos)
  await preparar(solicitud, turno, 'externos', candidatos)
  return turno
}
async function reclamar(puesto) {
  await comoAdmin()
  const envio = await rpc('admin_matching_reclamar', puesto.id, puesto.version)
  await db.exec('reset role')
  return envio
}
async function confirmar(envio, proveedorId = 'confirmacion-resend-prueba') {
  await comoServicio()
  await rpc('matching_confirmar_manual', envio.id, envio.tokenEnvio, proveedorId)
  await db.exec('reset role')
}
async function agregar(candidato) {
  return rpc('admin_matching_agregar', solicitud, candidato.email, candidato.nombre, candidato.fuenteUrl, candidato.evidencia, candidato.asunto, candidato.cuerpo)
}

test('la migración preserva entregas confirmadas, separa las ambiguas y bloquea el despacho automático antiguo', async () => {
  const { puestos } = await contexto(solicitudAntigua)
  const estadoDe = (email) => puestos.find(p => p.email === email)?.estado
  assert.equal(estadoDe(historicos.enviado), 'enviado')
  assert.equal(estadoDe(historicos.incierto), 'revision')
  assert.equal(estadoDe(historicos.sinIntentar), 'borrador')
  assert.equal((await contador(solicitudAntigua)).avisados, 1)
  await db.query("update diime_private.matching_procesos set disponible=now()-interval '1 second' where solicitud_id=$1", [solicitudAntigua])
  const trabajo = await rpc('matching_tomar', solicitudAntigua)
  if (trabajo?.turno) assert.equal(await siguiente(trabajo.turno, solicitudAntigua), null)
  assert.equal((await contador(solicitudAntigua)).avisados, 1)
})

test('cron envía solo al profesional registrado aunque existan dos candidatos externos y el reintento conserva los borradores', async () => {
  await fixture.altaProfesional()
  const turno = await seleccionar([candidatoA, candidatoB], [{ usuarioId: ids.personal, empresaId: null }])
  const aviso = await siguiente(turno)
  assert.equal(aviso.usuarioId, ids.personal)
  assert.equal(aviso.email, null)
  await rpc('matching_confirmar_envio', solicitud, turno, aviso.id)
  assert.equal(await siguiente(turno), null)
  const inicial = await contexto()
  assert.equal(inicial.puestos.filter(p => p.estado === 'borrador').length, 2)
  const borrador = inicial.puestos.find(p => p.estado === 'borrador')
  await rpc('matching_confirmar_envio', solicitud, turno, borrador.id)
  assert.equal((await contador()).avisados, 1)
  assert.equal((await contexto()).puestos.find(p => p.id === borrador.id).estado, 'borrador')
  await rpc('matching_cerrar', solicitud, turno, true)
  await db.query("update diime_private.matching_procesos set disponible=now()-interval '1 second' where solicitud_id=$1", [solicitud])
  const reintento = await rpc('matching_tomar', solicitud)
  assert.equal(await siguiente(reintento.turno), null)
  await rpc('matching_cerrar', solicitud, reintento.turno, false)
  assert.equal((await contexto()).puestos.filter(p => p.estado === 'borrador').length, 2)
  assert.equal((await contador()).avisados, 1)
  assert.equal(await contador(solicitud, ids.miembro), null)
})

test('cuando la búsqueda no encuentra candidatos el administrador puede recuperar las plazas pendientes', async () => {
  const turno = await seleccionar([])
  await rpc('matching_cerrar', solicitud, turno, false)
  assert.equal((await contador()).avisados, 0)
  await comoAdmin()
  const lista = await rpc('admin_matching_solicitudes')
  assert.ok(lista.some(p => p.id === solicitud))
  const id = await agregar(candidatoA)
  const demanda = await contexto()
  assert.equal(demanda.puestos.find(p => p.id === id)?.email, candidatoA.email)
  assert.equal((await contador()).avisados, 0)
})

test('los controles administrativos requieren autenticación, rol de administrador y confirmación de servicio', async () => {
  await seleccionar()
  const [puesto] = (await contexto()).puestos
  for (const [rol, actor] of [['anon', null], ['authenticated', ids.cliente]]) {
    await asumir(rol, actor)
    await errorEsperado(() => rpc('admin_matching_solicitudes'), /permiso|admin|autoriz|permission/i)
    await errorEsperado(() => rpc('admin_matching_contexto', solicitud), /permiso|admin|autoriz|permission/i)
    await errorEsperado(() => rpc('admin_matching_reclamar', puesto.id, puesto.version), /permiso|admin|autoriz|permission/i)
    await errorEsperado(() => rpc('admin_matching_guardar', puesto.id, puesto.version, 'Asunto cambiado', candidatoA.cuerpo), /permiso|admin|autoriz|permission/i)
    await errorEsperado(() => agregar(candidatoB), /permiso|admin|autoriz|permission/i)
    await errorEsperado(() => rpc('matching_confirmar_manual', puesto.id, ids.actor, 'inventado'), /permission denied/i)
  }
  await comoAdmin()
  await errorEsperado(() => rpc('matching_confirmar_manual', puesto.id, ids.actor, 'inventado'), /permission denied/i)
  await comoServicio()
  await errorEsperado(() => rpc('admin_matching_solicitudes'), /permission denied/i)
})

test('un administrador suspendido o de baja tampoco accede a candidatos externos', async () => {
  await db.query('insert into cuenta_restricciones values ($1,true)', [ids.actor])
  await comoAdmin()
  await errorEsperado(() => rpc('admin_matching_solicitudes'), /administraci[oó]n/i)
  await db.exec('reset role')
  await db.query('delete from cuenta_restricciones where usuario_id=$1', [ids.actor])
  await db.query('update profiles set cuenta_eliminada=now() where id=$1', [ids.actor])
  await comoAdmin()
  await errorEsperado(() => rpc('admin_matching_contexto', solicitud), /administraci[oó]n/i)
})

test('la edición de correo precede al envío, invalida la versión anterior y el segundo clic no autoriza otro mensaje', async () => {
  await seleccionar()
  const [puesto] = (await contexto()).puestos
  await comoAdmin()
  const asunto = 'Solicitud de fontanería revisada por el equipo de Diime'
  const cuerpo = 'Texto revisado para esta invitación. Puedes consultar en Diime una solicitud de fontanería en Madrid y decidir si te interesa enviar una oferta.'
  const version = await rpc('admin_matching_guardar', puesto.id, puesto.version, asunto, cuerpo)
  assert.notEqual(version, puesto.version)
  await errorEsperado(() => rpc('admin_matching_reclamar', puesto.id, puesto.version), /versi[oó]n|actualiz|cambiad|vigente/i)
  const modificada = (await contexto()).puestos.find(p => p.id === puesto.id)
  assert.equal(modificada.version, version)
  const envio = await reclamar(modificada)
  assert.equal(envio.estado, 'reclamado')
  assert.equal(envio.asunto, asunto)
  assert.equal(envio.cuerpo, cuerpo)
  assert.ok(envio.tokenEnvio && envio.tokenBaja)
  assert.equal((await reclamar(modificada)).estado, 'enviando')
  assert.equal((await contador()).avisados, 0)
  await confirmar(envio)
  assert.equal((await contador()).avisados, 1)
  assert.equal((await reclamar(modificada)).estado, 'enviado')
  assert.equal((await contador()).avisados, 1)
})

test('un fallo sin confirmación conserva el mismo borrador inmutable y no cuenta antes del acuse', async () => {
  await seleccionar()
  const [puesto] = (await contexto()).puestos
  const primerIntento = await reclamar(puesto)
  await comoServicio()
  await errorEsperado(() => rpc('matching_confirmar_manual', puesto.id, ids.miembro, 'token-incorrecto'), /token|reserva|vigente|válid|env[ií]o/i)
  assert.equal((await contador()).avisados, 0)
  await comoAdmin()
  await errorEsperado(() => rpc('admin_matching_guardar', puesto.id, puesto.version, 'Asunto cambiado', candidatoA.cuerpo), /borrador|envi|modific|versi[oó]n|edit|cambiad/i)
  await db.exec('reset role')
  await db.query("update diime_private.matching_destinos set reserva_hasta=now()-interval '1 second' where id=$1", [puesto.id])
  const repetido = await reclamar(puesto)
  assert.equal(repetido.estado, 'reclamado')
  assert.equal(repetido.id, primerIntento.id)
  assert.equal(repetido.asunto, primerIntento.asunto)
  assert.equal(repetido.cuerpo, primerIntento.cuerpo)
  assert.equal((await contador()).avisados, 0)
  await confirmar(repetido)
  assert.equal((await contador()).avisados, 1)
})

test('una entrega incierta fuera de la ventana idempotente requiere revisión y no se suma al contador', async () => {
  await seleccionar()
  const [puesto] = (await contexto()).puestos
  await reclamar(puesto)
  await db.query("update diime_private.matching_destinos set primer_intento=now()-interval '25 hours', reserva_hasta=now()-interval '1 second' where id=$1", [puesto.id])
  assert.equal((await reclamar(puesto)).estado, 'revision')
  assert.equal((await contador()).avisados, 0)
  assert.equal((await contexto()).puestos.find(p => p.id === puesto.id)?.estado, 'revision')
})

test('una baja tras preparar el borrador impide el envío y conserva el contador en cero', async () => {
  await seleccionar()
  const [puesto] = (await contexto()).puestos
  await comoServicio()
  await rpc('baja_invitaciones_matching', puesto.tokenBaja)
  await db.exec('reset role')
  assert.equal((await reclamar(puesto)).estado, 'omitido')
  assert.equal((await contador()).avisados, 0)
})

test('editar la solicitud invalida el borrador anterior y cerrar la solicitud impide reclamar el nuevo', async () => {
  const turno = await seleccionar()
  await rpc('matching_cerrar', solicitud, turno, false)
  const [viejo] = (await contexto()).puestos
  await db.query("update solicitudes set ubicacion='Granada' where id=$1", [solicitud])
  await comoAdmin()
  await errorEsperado(() => rpc('admin_matching_reclamar', viejo.id, viejo.version), /borrador|encontr|existe|solicitud|válid|vigente|cambiad|omitido/i)
  await db.exec('reset role')
  await seleccionar([candidatoC])
  const nuevo = (await contexto()).puestos.find(p => p.email === candidatoC.email)
  assert.ok(nuevo)
  await db.query("update solicitudes set estado='cerrada' where id=$1", [solicitud])
  assert.equal(await contador(), null)
  await comoAdmin()
  assert.equal((await rpc('admin_matching_reclamar', nuevo.id, nuevo.version)).estado, 'omitido')
})

test('el usuario no recibe contactos ni borradores y solo ve un proveedor tras confirmarse un envío manual', async () => {
  await seleccionar([candidatoA, candidatoB, candidatoC])
  const { puestos } = await contexto()
  assert.equal(puestos.length, 3)
  const previo = await contador()
  assert.deepEqual(Object.keys(previo).sort(), ['avisados', 'estado', 'solicitud_id'])
  assert.equal(previo.avisados, 0)
  const permiso = await reclamar(puestos[0])
  assert.equal((await contador()).avisados, 0)
  await confirmar(permiso)
  assert.equal((await contador()).avisados, 1)
  assert.equal(await contador(solicitud, ids.titular), null)
})

test('en las históricas se deduplican avisos y ofertas sin atribuir un aviso a quien solo ofertó', async () => {
  const historica = ids.solicitud // creada por la fixture antes de existir la cola
  await db.query(`insert into notificaciones(usuario_id, tipo, titulo, mensaje, link, metadata) values
    ($1, 'demanda_nueva', 'Nueva demanda', 'Reparación', '/demandas', jsonb_build_object('solicitud_id', $3::uuid)),
    ($1, 'demanda_nueva', 'Nueva demanda', 'Reparación', '/demandas?solicitud=' || $3::text || '&aspecto=demanda_nueva', '{}'),
    ($2, 'demanda_nueva', 'Otra demanda', 'Reparación', '/demandas?solicitud=' || $4::text, '{}')`,
  [ids.personal, ids.titular, historica, solicitud])
  await db.query(`insert into ofertas(solicitud_id,profesional_id,precio,tiempo_estimado,descripcion,estado) values
    ($1,$2,100,1,'Oferta del profesional ya avisado','enviada'),
    ($1,$3,200,1,'Oferta de otro profesional','en_negociacion'),
    ($1,$4,150,1,'Oferta retirada','retirada')`, [historica, ids.personal, ids.titular, ids.miembro])
  const demanda = await contexto(historica)
  assert.equal(demanda.avisados, 1)
  assert.equal(demanda.cubiertos, 2)
  assert.equal(demanda.ofertantes, 2)
  assert.equal(demanda.reservados, 0)
  assert.equal(await rpc('matching_tomar', historica), null)
})

test('no se pueden cubrir cuatro plazas ni crear dos borradores para el mismo contacto', async () => {
  await fixture.altaProfesional()
  await seleccionar([candidatoA], [{ usuarioId: ids.personal, empresaId: null }])
  await comoAdmin()
  await errorEsperado(() => agregar(candidatoA), /exist|duplicad|ocupad|registrad|candidat|reservad/i)
  await agregar(candidatoB)
  await errorEsperado(() => agregar(candidatoC), /tres|plaza|l[ií]mite|3|hueco/i)
  assert.equal((await contador()).avisados, 1)
})

test('si llegan tres ofertas mientras el borrador está abierto, la demanda sale de la lista y no se autoriza el correo', async () => {
  const turno = await seleccionar()
  await rpc('matching_cerrar', solicitud, turno, false)
  const [puesto] = (await contexto()).puestos
  for (const id of [ids.personal, ids.titular, ids.miembro]) {
    await db.query(`insert into ofertas(solicitud_id, profesional_id, precio, tiempo_estimado, descripcion, estado)
      values ($1,$2,100,1,'Oferta enviada','enviada')`, [solicitud, id])
  }
  await comoAdmin()
  const lista = await rpc('admin_matching_solicitudes')
  assert.ok(!lista.some(demanda => demanda.id === solicitud))
  assert.equal((await reclamar(puesto)).estado, 'omitido')
  assert.equal((await contador()).avisados, 0)
  assert.equal((await contador()).estado, 'con_ofertas')
})
