import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import ts from "typescript"
import { seleccionarContratoVigente, seleccionarEscrowContrato } from "../lib/historial-contratos.ts"

function action(file, name) {
  const source = ts.createSourceFile(file, readFileSync(new URL("../app/actions/" + file, import.meta.url), "utf8"), ts.ScriptTarget.Latest)
  const fn = source.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === name)
  const js = ts.transpileModule(fn.getText(source).replace(/^export /, ""), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  return db => {
    const deps = {
      createClient: async () => db,
      textoServidor: async text => text,
      validarEmpresaOperacion: async () => null,
      errorContenidoProhibido: () => null,
      obtenerMapaCategorias: async () => ({}),
      identidadesEmpresas: async () => ({}),
      seleccionarContratoVigente, seleccionarEscrowContrato,
    }
    return new Function(...Object.keys(deps), js + "\nreturn " + name)(...Object.values(deps))
  }
}

const requests = action("solicitudes.ts", "obtenerSolicitudesPorUsuario")
const offer = action("ofertas.ts", "crearOferta")
const auth = { getUser: async () => ({ data: { user: { id: "actor" } } }) }
const attachment = "https://diime.example/api/archivos/12345678-1234-1234-1234-123456789abc"

function history(updates, failure = null) {
  const rows = {
    solicitudes: [{ id: "request", cliente_id: "actor", estado: "completada" }],
    trabajos: [{ id: "job", estado: "completado", solicitud_id: "request", notas_privadas_proveedor: "privado" }],
    ofertas: [], transacciones_escrow: [], actualizaciones_trabajo: updates,
  }
  return requests({
    auth,
    from(table) {
      let columns
      const filters = {}, sort = []
      return {
        select(fields) { columns = fields.split(",").map(key => key.trim()); return this },
        eq(field, value) { filters[field] = value; return this },
        order(field, options) { sort.push([field, options.ascending]); return this },
        async maybeSingle() { return { data: null } },
        then(resolve) {
          if (table === failure) return resolve({ data: null, error: { message: "private db error" } })
          if (table !== "actualizaciones_trabajo") return resolve({ data: rows[table] })
          assert.deepEqual(filters, { trabajo_id: "job" })
          const events = [...rows[table]]
          for (const [field, ascending] of sort.reverse()) {
            events.sort((a, b) => (ascending ? 1 : -1) * a[field].localeCompare(b[field]))
          }
          resolve({ data: events.map(row => Object.fromEntries(columns.map(col => [col, row[col]]))) })
        },
      }
    },
  })()
}

test("the completed request retains the latest delivery and only its own files", async () => {
  const { data } = await history([
    { id: "a", created_at: "2026-11-02", tipo: "entrega", mensaje: "Anterior", archivos: ["anterior.pdf"] },
    { id: "c", created_at: "2026-11-03", tipo: "rechazo_entrega", mensaje: "Rechazo", archivos: ["rechazo.pdf"] },
    { id: "b", created_at: "2026-11-02", tipo: "entrega", mensaje: "Servicio terminado.", archivos: [attachment] },
    { id: "d", created_at: "2026-11-04", tipo: "mensaje", mensaje: "Cierre" },
  ])
  const job = data[0].trabajo
  assert.equal(job.mensaje_entrega, "Servicio terminado.")
  assert.deepEqual(job.archivos_entrega, [attachment])
  assert.deepEqual(job.actualizaciones.map(a => a.mensaje), ["Anterior", "Rechazo", "Cierre"])
  assert.doesNotMatch(JSON.stringify(job), /privado|rechazo\.pdf|anterior\.pdf/)
})

test("a delivery without files does not inherit old attachments", async () => {
  const { data } = await history([
    { id: "a", created_at: "2026-11-01", tipo: "entrega", archivos: [attachment] },
    { id: "b", created_at: "2026-11-02", tipo: "entrega", mensaje: "Servicio terminado." },
  ])
  assert.equal(data[0].trabajo.mensaje_entrega, "Servicio terminado.")
  assert.deepEqual(data[0].trabajo.archivos_entrega, [])
})

test("a milestone delivery is not presented as the whole job", async () => {
  const { data } = await history([{ tipo: "entrega", hito_id: "stage", mensaje: "Primera fase", archivos: [attachment] }])
  assert.equal(data[0].trabajo.mensaje_entrega, null)
  assert.deepEqual(data[0].trabajo.archivos_entrega, [])
})

test("incomplete history triggers retry instead of replacing existing data", async () => {
  for (const table of ["ofertas", "actualizaciones_trabajo"]) {
    const result = await history([], table)
    assert.equal(result.data, undefined)
    assert.match(result.error, /Inténtalo de nuevo/)
    assert.doesNotMatch(result.error, /private db error/)
  }
})

function send(profile) {
  return offer({
    auth,
    from(table) {
      assert.equal(table, "profesionales", "Stop before writing any offer")
      return {
        select(columns) { assert.equal(columns, "id"); return this },
        eq(column, id) { assert.deepEqual([column, id], ["id", "actor"]); return this },
        async maybeSingle() { return profile },
      }
    },
  })({ solicitud_id: "request", descripcion: "Instalación eléctrica" })
}

test("a missing profile prompts the provider to create one", async () => {
  const result = await send({ data: null, error: null })
  assert.equal(result.codigo, "SIN_PERFIL_PROFESIONAL")
  assert.match(result.error, /Mi Perfil/)
})

test("read failures do not tell an existing provider to create a profile", async () => {
  const result = await send({ data: null, error: { message: "private db error" } })
  assert.equal(result.codigo, "ERROR_LECTURA_PERFIL")
  assert.match(result.error, /Inténtalo de nuevo/)
  assert.doesNotMatch(result.error, /private db error|crear|Mi Perfil/)
})
