import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import ts from "typescript"

const codigo = ts.transpileModule(readFileSync("lib/matching/procesar.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function escenario(numeroInternos, numeroExternos, { errorBusqueda, errorEnvio, sinTrabajo } = {}) {
  const destinos = [], enviados = [], busquedas = [], cierres = [], eventos = []
  const trabajo = { id: "sol", turno: "turno", categoria: "Fontanería", ubicacion: "Madrid",
    requisitos: "Reparar caldera. Contacto: ana@ejemplo.es", internosListos: false, externosListos: false }
  const admin = { async rpc(nombre, args) {
    if (nombre === "matching_tomar") return { data: sinTrabajo ? null : trabajo }
    assert.equal(args.p_turno, trabajo.turno)
    switch (nombre) {
      case "matching_preparar": {
        const interno = args.p_fase === "internos"
        const completado = interno ? trabajo.internosListos : trabajo.externosListos
        if (!completado) {
          for (const candidato of args.p_candidatos.slice(0, 3 - destinos.length)) {
            destinos.push({ ...candidato, id: "destino" + destinos.length, categoria: trabajo.categoria, ubicacion: trabajo.ubicacion,
              titulo: "Demanda", mensaje: "Nueva demanda", link: "/demandas", tokenBaja: "baja" })
          }
          if (interno) trabajo.internosListos = true
          else trabajo.externosListos = true
        }
        return { data: destinos.length }
      }
      case "matching_siguiente_envio":
        return { data: destinos.find(d => !d.enviado && !args.p_excluir.includes(d.id)) ?? null }
      case "matching_confirmar_envio":
        destinos.find(d => d.id === args.p_destino).enviado = true
        return {}
      case "matching_cerrar":
        cierres.push(args.p_error)
        return {}
      default: throw new Error(nombre)
    }
  } }
  const dependencias = {
    "server-only": {},
    "@/lib/supabase/admin": { createAdminClient: () => admin },
    "@/lib/operaciones": { registrarEventoOperativo: async e => eventos.push(e) },
    "@/lib/emails/enviar": { enviarAvisoPorEmail: async e => enviados.push(e.idempotencyKey) },
    "./proveedores": { seleccionarProveedores: async () => Array.from({ length: numeroInternos }, (_, i) => ({ usuarioId: "prof" + i, email: null })) },
    "./externos": {
      buscarProveedoresExternos: async args => {
        busquedas.push(args)
        if (errorBusqueda && busquedas.length === 1) throw Error("Brave no disponible")
        return Array.from({ length: numeroExternos }, (_, i) => ({ email: "info@empresa" + i + ".es" }))
      },
      enviarInvitacionExterna: async args => {
        enviados.push(args.invitacionId)
        if (errorEnvio && enviados.filter(id => id === args.invitacionId).length === 1 && args.email === "info@empresa0.es") throw Error("Resend no disponible")
      },
    },
  }
  const modulo = { exports: {} }
  new Function("require", "module", "exports", codigo)(nombre => dependencias[nombre], modulo, modulo.exports)
  return { ejecutar: () => modulo.exports.procesarMatching("sol"), enviados, busquedas, cierres, eventos, destinos }
}

test("tres internos reciben sus avisos sin llamar al buscador externo", async () => {
  const e = escenario(3, 5)
  assert.equal((await e.ejecutar()).count, 3)
  assert.equal(e.busquedas.length, 0)
  assert.equal(e.enviados.length, 3)
})
test("uno interno y dos externos con reservas, y ningún contacto si faltan evidencias", async () => {
  for (const [internos, externos, esperados] of [[1, 5, 3], [0, 0, 0], [1, 1, 2]]) {
    const e = escenario(internos, externos)
    assert.equal((await e.ejecutar()).count, esperados)
    assert.doesNotMatch(e.busquedas[0].requisitos, /ana@/)
    assert.equal(e.enviados.length, esperados)
  }
})
test("una caída del buscador no pierde el aviso interno ni vuelve a enviarlo", async () => {
  const e = escenario(1, 2, { errorBusqueda: true })
  assert.equal((await e.ejecutar()).success, false)
  assert.equal(e.enviados.length, 1)
  assert.equal((await e.ejecutar()).count, 3)
  assert.equal(new Set(e.enviados).size, e.enviados.length)
  assert.deepEqual(e.cierres, [true, false])
})
test("un fallo de entrega permite los otros envíos y solo reintenta el pendiente con la misma clave", async () => {
  const e = escenario(0, 3, { errorEnvio: true })
  assert.equal((await e.ejecutar()).success, false)
  assert.equal(e.enviados.length, 3)
  assert.equal((await e.ejecutar()).success, true)
  assert.deepEqual(e.enviados, ["destino0", "destino1", "destino2", "destino0"])
  assert.equal(e.busquedas.length, 1)
})
test("un trabajo ya reclamado no inicia búsquedas ni envíos", async () => {
  const e = escenario(3, 0, { sinTrabajo: true })
  assert.equal((await e.ejecutar()).procesado, false)
  assert.deepEqual(e.enviados, [])
})
