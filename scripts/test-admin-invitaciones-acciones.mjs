import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const fuente = fs.readFileSync('app/actions/admin-invitaciones.ts', 'utf8')
const js = ts.transpileModule(fuente, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const uid = 'ab000000-0000-4000-8000-000000000001'
const solicitud = 'ab000000-0000-4000-8000-000000000002'
const puesto = 'ab000000-0000-4000-8000-000000000003'
const version = 'ab000000-0000-4000-8000-000000000004'
const destino = { solicitudId: solicitud, destinoId: puesto, version }
const texto = { asunto: 'Un proyecto de prueba', cuerpo: 'Un borrador de prueba revisado por administración. ' }

function escenario(opciones = {}) {
  const llamadas = []
  const fila = { id: solicitud, titulo: 'Pintura', categoria: 'Pintura', descripcion: 'Entrada', ubicacion: 'Madrid', avisados: 1, internos: 1, cubiertos: 1, reservados: 1, ofertantes: 0,
    puestos: [{ id: puesto, version, estado: 'borrador', email: 'info@pinturas.local', tokenBaja: 'token', nombre: 'Empresa', evidencia: 'Pintura en Madrid', asunto: '', cuerpo: '' }] }
  const sesion = {
    auth: { getUser: async () => ({ data: { user: opciones.sinSesion ? null : { id: uid } } }) },
    from: () => ({ select() { return this }, eq() { return this }, maybeSingle: async () => ({ data: { es_admin: opciones.admin !== false, cuenta_eliminada: opciones.eliminada } }) }),
    rpc: async (nombre, args) => {
      llamadas.push({ nombre, args })
      if (nombre === 'admin_matching_solicitudes') return opciones.sinMigrar ? { error: { code: 'PGRST202' } } : { data: [fila] }
      if (nombre === 'admin_matching_contexto') return { data: fila }
      if (nombre === 'admin_matching_reclamar') return { data: { id: puesto, solicitudId: solicitud, estado: opciones.estado || 'reclamado', tokenEnvio: 'lease', tokenBaja: 'token',
        email: fila.puestos[0].email, asunto: args.p_asunto, cuerpo: args.p_cuerpo } }
      if (nombre === 'admin_matching_guardar' || nombre === 'admin_matching_agregar') return { data: version }
      throw Error(nombre)
    },
  }
  const helpers = {
    esBuzonProfesional: email => email.startsWith('info@'),
    validarBorradorInvitacion: value => value,
    transporteInvitacionesConfigurado: () => !opciones.sinCorreo,
    pieInvitacionExterna: () => 'Enlace de baja de prueba',
    generarBorradorInvitacion: async () => texto,
    enviarInvitacionExterna: async args => { llamadas.push({ nombre: 'transporte', args }); if (opciones.ambiguo) throw Error('timeout'); return 'id-proveedor' },
  }
  const modules = {
    '@/lib/matching/externos': helpers, '@/lib/supabase/server': { createClient: async () => sesion },
    '@/lib/supabase/admin': { createAdminClient: () => ({ rpc: async (nombre, args) => { llamadas.push({ nombre, args }); return { error: null } } }) },
  }
  const exports = {}
  vm.runInNewContext(js, { exports, require: nombre => { assert.ok(modules[nombre]); return modules[nombre] }, URL })
  return { acciones: exports, llamadas }
}

test('cada acción exige sesión del administrador actual antes de leer o cambiar invitaciones', async () => {
  for (const opciones of [{ sinSesion: true }, { admin: false }, { eliminada: '2026-10-12' }, { actor: solicitud }]) {
    const { acciones: a, llamadas } = escenario(opciones)
    const actor = opciones.actor || uid
    const tareas = [a.listarInvitacionesAdmin(0, actor), a.generarBorradorAdmin(destino, actor), a.enviarInvitacionAdmin(destino, texto, actor),
      a.guardarBorradorAdmin(destino, texto, actor), a.agregarContactoAdmin(solicitud, {}, actor)]
    for (const r of await Promise.all(tareas)) assert.equal(r.ok, false)
    assert.equal(llamadas.length, 0)
  }
})

test('la bandeja incluye datos y pie exacto; distingue migración pendiente', async () => {
  const lista = await escenario().acciones.listarInvitacionesAdmin()
  assert.equal(lista.data.solicitudes[0].puestos[0].pie, 'Enlace de baja de prueba')
  assert.equal(Object.hasOwn(lista.data.solicitudes[0].puestos[0], 'tokenBaja'), false)
  const pendiente = await escenario({ sinMigrar: true }).acciones.listarInvitacionesAdmin()
  assert.equal(pendiente.ok, false); assert.match(pendiente.error, /base de datos/)
})

test('la generación guarda por versión, la edición es separada y ninguna envía', async () => {
  const { acciones: a, llamadas } = escenario()
  assert.equal((await a.generarBorradorAdmin(destino, uid)).ok, true)
  assert.equal((await a.guardarBorradorAdmin(destino, texto, uid)).ok, true)
  assert.deepEqual(llamadas.map(x => x.nombre), ['admin_matching_contexto', 'admin_matching_guardar', 'admin_matching_guardar'])
  assert.ok(llamadas.slice(1).every(({ args }) => args.p_version === version && args.p_cuerpo === texto.cuerpo))
})

test('valida la procedencia del contacto y rechaza el envío sin transporte antes de reservar', async () => {
  const { acciones: a, llamadas } = escenario({ sinCorreo: true })
  const contacto = { email: 'info@pintura.es', nombre: 'Taller', fuenteUrl: 'https://otro.es/contacto', evidencia: 'Pintura en Madrid' }
  assert.equal((await a.agregarContactoAdmin(solicitud, contacto, uid)).ok, false)
  assert.equal((await a.enviarInvitacionAdmin(destino, texto, uid)).ok, false)
  assert.equal(llamadas.length, 0)
  assert.equal((await a.agregarContactoAdmin(solicitud, { ...contacto, fuenteUrl: 'https://www.pintura.es/contacto' }, uid)).ok, true)
  assert.deepEqual(llamadas.map(x => x.nombre), ['admin_matching_agregar'])
})

test('envía el texto revisado con la identidad reservada y confirma únicamente la aceptación', async () => {
  const { acciones: a, llamadas } = escenario()
  assert.equal((await a.enviarInvitacionAdmin(destino, texto, uid)).ok, true)
  assert.deepEqual(llamadas.map(x => x.nombre), ['admin_matching_reclamar', 'transporte', 'matching_confirmar_manual'])
  assert.equal(llamadas[1].args.email, 'info@pinturas.local')
  assert.equal(llamadas[1].args.cuerpo, texto.cuerpo)
  assert.equal(llamadas[2].args.p_proveedor_id, 'id-proveedor')
  for (const estado of ['enviado', 'enviando', 'revision', 'omitido']) {
    const f = escenario({ estado })
    assert.equal((await f.acciones.enviarInvitacionAdmin(destino, texto, uid)).ok, estado === 'enviado')
    assert.deepEqual(f.llamadas.map(x => x.nombre), ['admin_matching_reclamar'])
  }
  const f = escenario({ ambiguo: true })
  assert.equal((await f.acciones.enviarInvitacionAdmin(destino, texto, uid)).codigo, 'ACTUALIZAR')
  assert.deepEqual(f.llamadas.map(x => x.nombre), ['admin_matching_reclamar', 'transporte'])
})
