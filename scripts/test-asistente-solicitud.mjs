import assert from "node:assert/strict"
import { test } from "node:test"
import { createLayoutLoader } from "./fixtures/layout-renderer.mjs"

const campos = {
  title: "", description: "", category: "", location: "", urgency: "", neededDate: "", budget: [0, 100000],
}
const propuesta = {
  titulo: "Reparar una fuga", descripcion: "Reparar una fuga en la tubería del lavabo.",
  categoria: "Fontanería", provincia: "Toledo", urgencia: null, fecha: null, minimo: null, maximo: 300,
}
const entrada = { idioma: "es", historial: [], anterior: null, mensaje: "Tengo una fuga en Toledo.", formulario: campos }
const salida = { mensaje: "¿Dónde está la fuga?", propuesta }

function servicio({ usuario = { id: "cliente" }, cuota = { data: true }, IA = salida } = {}) {
  const consultas = [], limites = []
  const load = createLayoutLoader({ language: () => "es", dependency: (nombre) => {
    if (nombre === "@/lib/ia/diime") return { consultarJsonIA: async (solicitud) => {
      consultas.push(solicitud)
      if (IA instanceof Error) throw IA
      return IA
    } }
    if (nombre === "@/lib/supabase/server") return { createClient: async () => ({
      auth: { getUser: async () => ({ data: { user: usuario } }) },
      rpc: async (rpc) => { limites.push(rpc); return cuota },
    }) }
  } })
  const { conversarSolicitud } = load("app/actions/asistente-solicitud.ts")
  return { consultas, limites, conversar: (datos) => conversarSolicitud(datos, "cliente") }
}

test("sesión, datos y cuota se verifican antes de pedir un borrador", async () => {
  for (const [opciones, datos, error] of [
    [{ usuario: null }, entrada, "sesion"],
    [{ usuario: { id: "cuenta-distinta" } }, entrada, "sesion"],
    [{ usuario: { is_anonymous: true } }, entrada, "sesion"],
    [{}, { ...entrada, mensaje: " ".repeat(100) }, "datos"],
    [{}, { ...entrada, historial: Array(9).fill({ rol: "asistente", texto: "x" }) }, "datos"],
    [{}, { ...entrada, formulario: { ...campos, archivos: ["privado"] } }, "datos"],
    [{ cuota: { data: false } }, entrada, "cuota"],
    [{ cuota: { error: "DB" } }, entrada, "servicio"],
  ]) {
    const s = servicio(opciones)
    assert.equal((await s.conversar(datos)).error, error)
    assert.equal(s.consultas.length, 0)
  }
})

test("valida la propuesta y conserva el historial sin modificar la solicitud", async () => {
  const s = servicio()
  const historial = [{ rol: "asistente", texto: "¿En qué provincia?" }]
  const resultado = await s.conversar({ ...entrada, historial })
  assert.equal(resultado.data.propuesta.provincia, "Toledo")
  assert.equal(s.consultas[0].datos.historial[0].texto, historial[0].texto)
  assert.equal(s.consultas[0].datos.formulario.budget, null, "El rango inicial del formulario no es un presupuesto indicado por el cliente")
  assert.deepEqual(s.limites, ["consumir_cuota_asistente_solicitud"])
  for (const cambio of [
    { categoria: "Categoría inventada" }, { provincia: "Atlantis" }, { fecha: "2025-02-31" },
    { fecha: "2020-01-01" }, { fecha: "2099-12-01", urgencia: "alta" },
    { minimo: 600 }, { maximo: 500000 }, { publicar: true },
  ]) {
    const mal = servicio({ IA: { ...salida, propuesta: { ...propuesta, ...cambio } } })
    assert.equal((await mal.conversar(entrada)).error, "servicio")
  }
})

function interfaz() {
  const estado = [], aplicados = []
  let indice = 0, fallar = false
  let borrador = { ...campos }
  const load = createLayoutLoader({ language: () => "es", dependency: (nombre) => {
    if (nombre === "react") return {
      useId: () => "asistente",
      useEffect: () => {},
      useState: (inicial) => {
        const i = indice++
        if (!(i in estado)) estado[i] = inicial
        return [estado[i], (valor) => { estado[i] = typeof valor === "function" ? valor(estado[i]) : valor }]
      },
      useRef: (inicial) => { const i = indice++; return estado[i] ??= { current: inicial } },
    }
    if (nombre === "@/components/idioma-provider") return { useIdioma: () => ({ t: (k) => k, idioma: "es" }) }
    if (nombre === "@/components/ui/button") return { Button: "button" }
    if (nombre === "@/components/ui/textarea") return { Textarea: "textarea" }
    if (nombre === "@/app/actions/asistente-solicitud") return { conversarSolicitud: async () => fallar ? { error: "servicio" } : { data: salida } }
  } })
  const { AsistenteSolicitud } = load("components/asistente-solicitud.tsx")
  function elementos() {
    indice = 0
    const arbol = AsistenteSolicitud({ leer: () => borrador, aplicar: (v) => aplicados.push(v), disabled: false })
    const recorrer = (nodo) => Array.isArray(nodo) ? nodo.flatMap(recorrer)
      : nodo?.props ? [nodo, ...recorrer(nodo.props.children)] : []
    return recorrer(arbol)
  }
  const porTipo = (tipo) => elementos().find((n) => n.type === tipo)
  return {
    aplicados, editar: () => { borrador = { ...borrador, title: "Edición manual" } }, fallar: () => { fallar = true },
    async preguntar() {
      porTipo("textarea").props.onChange({ target: { value: "Tengo una fuga en Toledo" } })
      await porTipo("form").props.onSubmit({ preventDefault() {} })
    },
    aceptar() { elementos().find((n) => n.props.children === "Aplicar al formulario").props.onClick() },
    error: () => elementos().find((n) => n.props.role === "alert")?.props.children,
    mensaje: () => porTipo("textarea").props.value,
  }
}

test("solo la aceptación explícita aplica la propuesta y se conservan las ediciones posteriores", async () => {
  const ui = interfaz()
  await ui.preguntar()
  assert.equal(ui.aplicados.length, 0)
  ui.editar()
  ui.aceptar()
  assert.ok(ui.error().includes("cambiado"))
  assert.equal(ui.aplicados.length, 0)
  await ui.preguntar()
  ui.aceptar()
  assert.equal(ui.aplicados.length, 1)
  assert.deepEqual(structuredClone(ui.aplicados[0]), {
    title: propuesta.titulo, description: propuesta.descripcion, category: "Fontanería", location: "Toledo", budget: [0, 300],
  })
})

test("si falla la IA se conserva el mensaje y el formulario sigue intacto", async () => {
  const ui = interfaz()
  ui.fallar()
  await ui.preguntar()
  assert.ok(ui.error().includes("disponible"))
  assert.equal(ui.mensaje(), "Tengo una fuga en Toledo")
  assert.equal(ui.aplicados.length, 0)
})
