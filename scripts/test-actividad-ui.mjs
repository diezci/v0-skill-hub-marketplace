import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"
import { createRequire } from "node:module"
import ts from "typescript"

const require = createRequire(import.meta.url)
const jsx = require("react/jsx-runtime")

function cargar(file, dependencias, globals = {}) {
  const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  })
  const module = { exports: {} }
  vm.runInNewContext(outputText, {
    module, exports: module.exports, URL, URLSearchParams, ...globals,
    require(nombre) {
      if (nombre === "react/jsx-runtime") return jsx
      if (nombre in dependencias) return dependencias[nombre]
      throw new Error(`Dependencia sin simular: ${nombre}`)
    },
  }, { filename: file })
  return module.exports
}

// Exercise actual navigation effects: merely entering a section must not erase
// pending activity; the correct tab mounts before focus and scrolling happen.
let cursor = 0
const refs = [], states = [], effects = [], previousEffects = []
const hooks = {
  useRef(initial) { const i = cursor++; return refs[i] ||= { current: initial } },
  useState(initial) {
    const i = cursor++
    if (!(i in states)) states[i] = initial
    return [states[i], value => { states[i] = typeof value === "function" ? value(states[i]) : value }]
  },
  useEffect(fn, deps) {
    const i = cursor++
    if (!previousEffects[i] || deps.some((dep, j) => dep !== previousEffects[i].deps[j])) {
      effects.push(() => {
        previousEffects[i]?.cleanup?.()
        previousEffects[i] = { deps, cleanup: fn() }
      })
    }
  },
}
const listeners = new Map(), frames = new Map(), seen = []
let frameId = 0, mounted = false, tab = "activos"
const element = {
  dataset: {},
  focus: () => seen.push("focus"),
  scrollIntoView: () => seen.push("scroll"),
}
const query = "trabajo=job-cancelado&notificacion=notice-1"
class ClickTarget { closest() { return { href: `https://www.diime.es/mis-trabajos?${query}` } } }
const { useDestinoNotificacion } = cargar("hooks/use-destino-notificacion.ts", {
  react: hooks, "next/navigation": { useSearchParams: () => new URLSearchParams(query) },
}, {
  Element: ClickTarget,
  window: { location: { origin: "https://www.diime.es", pathname: "/mis-trabajos", href: `https://www.diime.es/mis-trabajos?${query}` } },
  document: {
    getElementById: id => mounted && id === "trabajo-job-cancelado" ? element : null,
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: (name, handler) => { if (listeners.get(name) === handler) listeners.delete(name) },
  },
  requestAnimationFrame: fn => { frames.set(++frameId, fn); return frameId },
  cancelAnimationFrame: id => frames.delete(id),
})
const select = value => { tab = value }
function render(cargando) {
  cursor = 0
  useDestinoNotificacion({ cargando, seleccionar: select, resolver: params => ({ id: `trabajo-${params.get("trabajo")}`, tab: "cancelados" }) })
  effects.splice(0).forEach(fn => fn())
}
function frame() { const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn()) }
render(true)
assert.equal(tab, "activos")
assert.equal(frames.size, 0)
render(false)
assert.equal(tab, "cancelados")
frame()
assert.equal(seen.length, 0, "Wait until the tab content actually mounts")
mounted = true
frame()
assert.equal(seen.join(","), "scroll,focus")
render(false)
frame()
assert.equal(seen.length, 2, "Background refresh must not steal focus")
tab = "activos"
listeners.get("click")({ button: 0, target: new ClickTarget() })
render(false)
frame()
assert.equal(tab, "cancelados", "Opening the same notification twice must restore its tab")
assert.equal(seen.length, 4)

let idsMarcados = null
const { AvisosTarjeta } = cargar("components/avisos-tarjeta.tsx", {
  react: { useState: initial => [initial, () => {}] },
  "lucide-react": { Bell: "Bell", CheckCheck: "CheckCheck", Loader2: "Loader2" },
  "@/components/ui/button": { Button: "Button" },
  "@/components/idioma-provider": { useIdioma: () => ({ idioma: "es", t: x => x }) },
  "@/lib/i18n-notificaciones": { traducirTextoNotificacion: (_idioma, text) => text },
})
const avisos = [{ id: "notice-a", tipo: "progreso_trabajo", titulo: "Progreso actualizado: 40%", mensaje: "Fachada norte" }]
const walk = node => Array.isArray(node) ? node.flatMap(walk) : !node || typeof node !== "object" ? [] : [node, ...[].concat(node.props?.children || []).flatMap(walk)]
const tree = AvisosTarjeta({ avisos, onMarcarLeidas: async ids => { idsMarcados = ids } })
assert.equal(idsMarcados, null, "Showing the card does not mark it read")
await walk(tree).find(node => node.type === "Button").props.onClick()
assert.equal(idsMarcados.join(","), "notice-a", "Mark only notifications belonging to this card")
assert.equal(walk(AvisosTarjeta({ avisos })).filter(node => node.type === "Button").length, 0, "A read snapshot keeps the explanation without a read action")
assert.equal(AvisosTarjeta({ avisos: [] }), null)

// A replacement dispute must not claim notifications from an earlier withdrawn
// case on the same job, nor mark that earlier case as read from its own card.
const disputas = [
  { id: "case-b", trabajo_id: "job-1", estado: "abierta", created_at: "2026-09-18" },
  { id: "case-a", trabajo_id: "job-1", estado: "retirada", created_at: "2026-09-17" },
  { id: "case-c", trabajo_id: "job-2", estado: "abierta", created_at: "2026-09-18" },
]
const avisosDisputas = [
  { id: "notice-case-a", trabajo_id: "job-1", metadata: { disputa_id: "case-a" } },
  { id: "notice-case-b", trabajo_id: "job-1", link: "/mis-trabajos?trabajo=job-1&disputa=case-b" },
  { id: "legacy-ambiguous", trabajo_id: "job-1" },
  { id: "legacy-unique", trabajo_id: "job-2" },
]
let resolverDisputa
const nombres = values => Object.fromEntries(values.split(" ").map(name => [name, name]))
const { default: MisDisputas } = cargar("components/mis-disputas.tsx", {
  react: { useState: initial => [Array.isArray(initial) ? disputas : initial === true ? false : initial, () => {}], useEffect: () => {} },
  "@/components/idioma-provider": { useT: () => text => text, useIdioma: () => ({ idioma: "es" }) },
  "@/lib/i18n": { localeDe: () => "es-ES" },
  "@/hooks/use-notificaciones-seccion": { useNotificacionesSeccion: () => ({
    paraEntidad: ({ trabajoId }) => avisosDisputas.filter(aviso => aviso.trabajo_id === trabajoId),
    marcarLeidas: async ids => { idsMarcados = ids },
  }) },
  "@/hooks/use-destino-notificacion": { useDestinoNotificacion: ({ resolver }) => { resolverDisputa = resolver } },
  "@/components/avisos-tarjeta": { AvisosTarjeta: "AvisosTarjeta" },
  "next/link": { default: "Link" },
  "@/components/ui/card": nombres("Card CardContent"),
  "@/components/ui/badge": nombres("Badge"),
  "lucide-react": nombres("Loader2 Scale Briefcase Clock CheckCircle2 XCircle FileText ArrowRight"),
  "@/app/actions/disputes": { obtenerMisDisputas: () => { throw new Error("Unexpected load") }, retirarDisputa: () => { throw new Error("Unexpected mutation") } },
  "@/hooks/use-toast": { useToast: () => ({ toast: () => {} }) },
  "@/components/adjuntos-lista": nombres("AdjuntosLista"),
  "@/components/ui/alert-dialog": nombres("AlertDialog AlertDialogAction AlertDialogCancel AlertDialogContent AlertDialogDescription AlertDialogFooter AlertDialogHeader AlertDialogTitle"),
})
const casos = walk(MisDisputas({ rol: "proveedor" })).filter(node => node.type === "Card")
const avisosCaso = id => walk(casos.find(node => node.props.id === `disputa-${id}`)).find(node => node.type === "AvisosTarjeta").props
assert.equal(avisosCaso("case-a").avisos.map(aviso => aviso.id).join(","), "notice-case-a")
assert.equal(avisosCaso("case-b").avisos.map(aviso => aviso.id).join(","), "notice-case-b")
assert.equal(avisosCaso("case-c").avisos.map(aviso => aviso.id).join(","), "legacy-unique")
await walk(AvisosTarjeta(avisosCaso("case-b"))).find(node => node.type === "Button").props.onClick()
assert.equal(idsMarcados.join(","), "notice-case-b", "Reading replacement B must not mark earlier A or ambiguous legacy notices")
assert.equal(resolverDisputa(new URLSearchParams("trabajo=job-1&disputa=case-a")).id, "disputa-case-a", "Exact old case wins over newer case on the same job")
assert.equal(resolverDisputa(new URLSearchParams("trabajo=job-1&disputa=missing")), null, "An unavailable exact case must not focus a different one")
assert.equal(resolverDisputa(new URLSearchParams("trabajo=job-1")), null, "Ambiguous legacy links stay at the section")
assert.equal(resolverDisputa(new URLSearchParams("trabajo=job-2")).id, "disputa-case-c", "Unique legacy case stays navigable")
console.log("Activity UI OK: navigation, reopening, scoped reading, snapshots and exact dispute targeting after reopening a case.")

// Read the same fields as the participant action. The case may have closed
// before the job was eventually paid and completed.
let actor = "cliente"
const mediaciones = [
  { id: "sin-pago", estado_trabajo_previo: "pendiente_pago", resolucion: "cliente", actual: "cancelado" },
  { id: "reanudada", estado_trabajo_previo: "pendiente_pago", resolucion: "proveedor", actual: "completado" },
  { id: "fin-hitos", estado_trabajo_previo: "en_progreso", resolucion: "cliente", actual: "cancelado" },
  { id: "mas-hitos", estado_trabajo_previo: "en_progreso", resolucion: "proveedor", actual: "en_progreso" },
].map(d => ({
  ...d, trabajo_id: d.id, origen: "usuario", escrow_id: null, estado: "resuelta", created_at: "2026-12-22",
  cliente_id: "cliente", profesional_id: "proveedor", tipo: "cliente",
}))
function from(tabla) {
  let campos, id
  return {
    select(columnas) { campos = columnas.split(",").map(x => x.trim()); return this },
    or() { return this },
    order() {
      assert.equal(tabla, "disputas")
      return { data: mediaciones.map(d => Object.fromEntries(campos.map(c => [c, d[c]]))) }
    },
    in() { assert.equal(tabla, "profiles"); return { data: [] } },
    eq(_, valor) { id = valor; return this },
    maybeSingle() {
      assert.equal(tabla, "trabajos")
      return { data: { estado: mediaciones.find(d => d.trabajo_id === id).actual } }
    },
  }
}
const { obtenerMisDisputas } = cargar("app/actions/disputes.ts", {
  "@/lib/supabase/server": { createClient: async () => ({ from, auth: { getUser: async () => ({ data: { user: { id: actor } } }) } }) },
  "@/lib/supabase/admin": {}, "@/lib/i18n-servidor": {}, "@/lib/notificaciones-contexto": {},
  "@/lib/empresas/identidad": {}, "@/lib/empresas/notificaciones": {}, "@/lib/flujo-pagos": {}, "@/lib/entregas": {}, "next/cache": {},
})
const texto = n => Array.isArray(n) ? n.map(texto).join(" ") : typeof n === "string" ? n : n?.props ? texto(n.props.children) : ""
for (actor of ["cliente", "proveedor"]) {
  const { data } = await obtenerMisDisputas()
  disputas.splice(0, disputas.length, ...data)
  const conPago = { ...data[0], id: "pagada", escrow_id: "pago", estado_trabajo_previo: "en_progreso", hito: { id: "hito" } }
  disputas.push(conPago, { ...conPago, id: "liberada", resolucion: "proveedor" }, { ...conPago, id: "parcial", resolucion: "parcial" })
  const tarjetas = walk(MisDisputas({ rol: actor })).filter(n => n.type === "Card")
  const caso = id => texto(tarjetas.find(n => n.props.id === `disputa-${id}`))
  assert.match(caso("sin-pago"), /canceló la contratación antes del pago/)
  assert.match(caso("reanudada"), /quedó pendiente de pago/)
  assert.match(caso("sin-pago"), actor === "cliente" ? /Resuelta a tu favor/ : /Resuelta en tu contra/)
  assert.match(caso("fin-hitos"), /canceló los hitos pendientes sin modificar los pagos anteriores/)
  assert.match(caso("mas-hitos"), /mantuvo los hitos pendientes sin modificar los pagos anteriores/)
  for (const d of mediaciones) assert.doesNotMatch(caso(d.id), /reembolsado|liberado el pago/)
  assert.match(caso("pagada"), /reembolsado el importe/)
  assert.match(caso("liberada"), /liberado el pago/)
  assert.match(caso("parcial"), /reembolsado una parte/)
  disputas.splice(0, disputas.length, { ...data[0], estado: "abierta" }, { ...conPago, estado: "abierta" })
  const mixtas = walk(MisDisputas({ rol: actor })).filter(n => n.type === "Card")
  assert.match(texto(mixtas[0]), /no afecta a ningún pago confirmado/)
  assert.doesNotMatch(texto(mixtas[0]), /pago sigue confirmado/)
  assert.match(texto(mixtas[1]), /pago sigue confirmado/)
}
console.log("Mediation history OK for both parties before payment, between milestones, after resuming, and for paid disputes.")
