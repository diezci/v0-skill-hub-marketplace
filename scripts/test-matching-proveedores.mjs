import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

const modulo = ts.transpileModule(readFileSync("lib/matching/proveedores.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const solicitud = { titulo: "Reparar caldera", descripcion: "Sustitución de bomba. Contacto: cliente@correo.test", categoria: { nombre: "Fontanería" } }
function candidato(i, cambios = {}) {
  return {
    usuario_id: "usuario-" + String(i).padStart(3, "0"), empresa_id: null, titulo: "Fontanería",
    descripcion: null, habilidades: [], categorias: ["Fontanería"], experiencia: 2, trabajos: 8, ...cambios,
  }
}
function entorno(candidatos, consultarJsonIA, demanda = solicitud, errorCandidatos = null) {
  const exports = {}
  runInNewContext(modulo, { exports, require: nombre => {
    if (nombre === "server-only") return {}
    assert.equal(nombre, "@/lib/ia/diime")
    return { consultarJsonIA }
  } })
  const filtros = { select: () => filtros, eq: () => filtros, maybeSingle: async () => ({ data: demanda }) }
  const admin = {
    from(nombre) { assert.equal(nombre, "solicitudes"); return filtros },
    rpc(nombre, args) {
      assert.equal(nombre, "matching_candidatos_demanda")
      assert.equal(args.p_solicitud_id, "solicitud")
      let limite, cursor = ""
      const consulta = {
        order(columna) { assert.equal(columna, "usuario_id"); return consulta },
        limit(n) { limite = n; return consulta },
        gt(columna, valor) { assert.equal(columna, "usuario_id"); cursor = valor; return consulta },
        then(resolve) { resolve({ data: candidatos.filter(c => c.usuario_id > cursor).slice(0, limite), error: errorCandidatos }) },
      }
      return consulta
    },
  }
  return async () => JSON.parse(JSON.stringify(await exports.seleccionarProveedores(admin, "solicitud")))
}

test("vincula las referencias devueltas con los contactos reales y admite menos de tres", async () => {
  const candidatos = [candidato(1), candidato(2, { empresa_id: "empresa-a" }), candidato(3)]
  const ejecutar = entorno(candidatos, async ({ datos }) => {
    assert.doesNotMatch(JSON.stringify(datos), /usuario-|empresa-a|cliente@correo/)
    assert.deepEqual(Array.from(datos.perfiles, p => p.referencia), [1, 2, 3])
    return { referencias: [2] }
  })
  assert.deepEqual(await ejecutar(), [{ usuarioId: "usuario-002", empresaId: "empresa-a" }])
})

test("considera los candidatos de páginas posteriores y limita el tamaño de la petición a la IA", async () => {
  const candidatos = Array.from({ length: 205 }, (_, i) => candidato(i))
  candidatos[204].habilidades = ["caldera", "bomba"]
  const ejecutar = entorno(candidatos, async ({ datos }) => {
    assert.equal(datos.perfiles.length, 40)
    assert.equal(datos.perfiles[0].habilidades[0], "caldera")
    return { referencias: [1] }
  })
  assert.deepEqual(await ejecutar(), [{ usuarioId: "usuario-204", empresaId: null }])
})

test("la falta de afinidad, la demanda cerrada o la ausencia de cobertura dejan la selección vacía", async () => {
  assert.deepEqual(await entorno([candidato(1)], async () => ({ referencias: [] }))(), [])
  assert.deepEqual(await entorno([], () => assert.fail("IA sin candidatos"))(), [])
  assert.deepEqual(await entorno([candidato(1)], () => assert.fail("IA sin demanda"), null)(), [])
})

test("no invita a perfiles inventados, duplicados ni fuera del límite; errores reintentables", async () => {
  const candidatos = [candidato(1), candidato(2), candidato(3), candidato(4)]
  for (const referencias of [[2, 2], [0], [1, 2, 3, 4], ["inventado"], [5], [1.5], null]) {
    await assert.rejects(entorno(candidatos, async () => ({ referencias })), /selección de proveedores inválida/)
  }
  await assert.rejects(entorno(candidatos, async () => { throw new Error("IA sin configurar") }), /IA sin configurar/)
  await assert.rejects(entorno([], () => assert.fail("consulta fallida"), solicitud, { code: "error" }), /proveedores elegibles/)
})
