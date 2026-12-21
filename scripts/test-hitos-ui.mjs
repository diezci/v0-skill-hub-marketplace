import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import vm from "node:vm"
import ts from "typescript"

const jsx = (type, props) => ({ type, props })
const walk = node => Array.isArray(node) ? node.flatMap(walk) : node && typeof node === "object" && node.props ? [node, ...walk(node.props.children)] : []
const text = node => Array.isArray(node) ? node.map(text).join("") : node && typeof node === "object" ? text(node.props?.children) : typeof node === "boolean" ? "" : String(node ?? "")
const t = (key, params = {}) => key.replace(/\{([^}]+)\}/g, (_, name) => String(params[name] ?? `{${name}}`))
const ui = new Proxy({ __esModule: true, default: "Link" }, { get: (obj, name) => name in obj ? obj[name] : String(name) })

function compile(file, dependency) {
  const module = { exports: {} }
  const compiled = ts.transpileModule(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }, reportDiagnostics: true,
  })
  assert.equal(compiled.diagnostics.length, 0)
  vm.runInNewContext(compiled.outputText, { module, exports: module.exports, console, Date, Intl, Set, crypto: { randomUUID }, require: dependency })
  return module.exports
}
const domain = compile("lib/hitos.ts", name => { throw Error(name) })
const urgencias = compile("lib/urgencias.ts", name => { throw Error(name) })
const baseHitos = () => [
  { id: "10000000-0000-4000-8000-000000000001", titulo: "Preparación", descripcion: "", criterio_aceptacion: "Material recibido", fecha_limite: "2027-01-01", importe_centimos: 3000 },
  { id: "10000000-0000-4000-8000-000000000002", titulo: "Entrega", descripcion: "", criterio_aceptacion: "Entrega revisada", fecha_limite: "2027-01-02", importe_centimos: 7000 },
]
function harness(file, named = "default", actions = {}) {
  const states = []
  let cursor = 0
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = typeof initial === "function" ? initial() : initial; return [states[i], next => { states[i] = typeof next === "function" ? next(states[i]) : next }] },
    useEffect() {}, useId() { return "hitos-test" }, useCallback(fn) { return fn },
  }
  const exported = compile(file, name => {
    if (name === "react") return hooks
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx }
    if (name === "@/components/idioma-provider") return { useIdioma: () => ({ t, idioma: "es" }) }
    if (name === "@/lib/hitos") return domain
    if (name === "@/lib/urgencias") return urgencias
    if (name === "@/lib/utils") return { cn: (...args) => args.filter(Boolean).join(" ") }
    if (name === "@/lib/comisiones") return { formatearPrecio: n => `${n} €`, calcularTotalCliente: n => ({ comisionCliente: n / 10, totalCliente: n * 1.1 }), calcularPagoProveedor: n => ({ pagoNeto: n * .9 }) }
    if (name === "next/navigation") return { useParams: () => ({ ofertaId: "offer-id" }), useRouter: () => ({ push() {} }) }
    if (name.startsWith("@/app/actions/")) return actions
    return ui
  })
  return { render(props = {}) { cursor = 0; return exported[named](props) }, state(index, value) { states[index] = value } }
}
const button = (tree, label) => walk(tree).find(node => node.type === "Button" && text(node).trim() === label)

test("request lists show the requested stages, independently of any offer or work plan", () => {
  const resumen = harness("components/hitos/resumen-plan-hitos.tsx", "HitosSolicitud")
  const fases = baseHitos()
  const solicitud = { modalidad_pago: "hitos", hitos_sugeridos: fases, plan_hitos: [{ titulo: "Oferta distinta" }] }
  const tarjeta = resumen.render({ solicitud })
  assert.equal(tarjeta.type, "details")
  assert.equal(tarjeta.props.open, undefined)
  assert.match(text(tarjeta), /Hitos de la solicitud2 fasesPreparación · Entrega/)
  assert.doesNotMatch(text(tarjeta), /Oferta distinta/)
  const detalle = resumen.render({ solicitud, expandido: true })
  assert.equal(detalle.props.open, true)
  assert.equal(walk(detalle).find(n => n.props.hitos)?.props.hitos, fases)
  assert.equal(resumen.render({ solicitud: { modalidad_pago: "unico" } }), null)
  assert.match(text(resumen.render({ solicitud: { modalidad_pago: "hitos", hitos_sugeridos: [] } })), /Fases por concretar/)
})

test("each requested stage displays its date, amount and acceptance criterion, including older undated suggestions", () => {
  const timeline = harness("components/hitos/resumen-plan-hitos.tsx", "ResumenPlanHitos")
  const [primera, segunda] = baseHitos()
  const plan = timeline.render({ hitos: [
    { ...primera, descripcion: "Documentar el estado inicial", importe_centimos: 12345 },
    { ...segunda, fecha_limite: "", importe_centimos: 0, criterio_aceptacion: "" },
  ] })
  const fases = walk(plan).filter(node => node.type === "li")
  assert.equal(fases.length, 2)
  assert.equal(walk(fases[0]).find(n => n.type === "time").props.dateTime, "2027-01-01")
  assert.match(text(fases[0]), /Preparación123,45\s*€/)
  assert.match(text(fases[0]), /Documentar el estado inicialCriterio de aceptaciónMaterial recibido/)
  assert.match(text(fases[1]), /EntregaImporte por acordarFecha por acordar/)
  assert.doesNotMatch(text(fases[1]), /0,00|Criterio de aceptación/)
})

test("both parties can add and remove draft milestones without altering the remaining IDs", () => {
  for (const parte of ["cliente", "proveedor"]) {
    const editor = harness("components/hitos/plan-hitos-editor.tsx", "PlanHitosEditor")
    let hitos = baseHitos()
    const render = () => editor.render({ value: hitos, onChange: value => { hitos = value }, totalCentimos: 10000 })
    button(render(), "Añadir hito").props.onClick()
    assert.equal(hitos.length, 3, parte)
    assert.notEqual(hitos[2].id, hitos[1].id)
    const quitar = walk(render()).find(node => node.props?.["aria-label"] === "Quitar hito 2")
    quitar.props.onClick()
    assert.equal(hitos.length, 2)
    assert.equal(hitos[0].id, baseHitos()[0].id)
    assert.equal(domain.validarPlanHitos(hitos, 10000), "Escribe un título de hasta 160 caracteres para cada hito.")
  }
})

test("paid milestones cannot be edited, deleted or crossed by reordering; plan totals must balance", () => {
  const editor = harness("components/hitos/plan-hitos-editor.tsx", "PlanHitosEditor")
  const hitos = baseHitos()
  const tree = editor.render({ value: hitos, onChange() {}, totalCentimos: 10000, bloqueados: [hitos[0].id] })
  const nodes = walk(tree)
  for (const label of ["Quitar hito 1", "Bajar hito 1", "Subir hito 2"]) assert.equal(nodes.find(node => node.props?.["aria-label"] === label)?.props.disabled, true, label)
  assert.equal(nodes.find(node => node.type === "Input" && node.props.value === "Preparación")?.props.disabled, true)
  assert.equal(nodes.find(node => node.type === "Textarea" && node.props.value === "Material recibido")?.props.disabled, true)
  assert.match(text(tree), /100,00/)
  assert.equal(domain.validarPlanHitos(hitos, 10000), null)
  assert.match(domain.validarPlanHitos([{ ...hitos[0], importe_centimos: 3001 }, hitos[1]], 10000), /suma/)
})

test("equal allocation uses whole cents and never redistributes a paid milestone", () => {
  const editor = harness("components/hitos/plan-hitos-editor.tsx", "PlanHitosEditor")
  let hitos = [...baseHitos(), { ...baseHitos()[1], id: randomUUID(), importe_centimos: 0 }]
  const pagado = hitos[0]
  const render = totalCentimos => editor.render({
    value: hitos, onChange: next => { hitos = next }, totalCentimos, bloqueados: [pagado.id],
  })
  assert.equal(button(render(3099), "Repartir por igual").props.disabled, true)
  button(render(10001), "Repartir por igual").props.onClick()
  assert.equal(hitos[0], pagado)
  assert.deepEqual(Array.from(hitos, h => h.importe_centimos), [3000, 3501, 3500])
  assert.equal(walk(render(10001)).filter(n => n.props.type === "range").length, 2)
})

test("removing a phase releases its share; a lower budget leaves amounts intact until edited", () => {
  const editor = harness("components/hitos/plan-hitos-editor.tsx", "PlanHitosEditor")
  let hitos = baseHitos()
  const render = totalCentimos => editor.render({
    value: hitos, onChange: next => { hitos = next }, totalCentimos, sugerencia: true,
  })
  const sinTotal = render(0)
  assert.equal(button(sinTotal, "Repartir por igual").props.disabled, true)
  assert.match(text(sinTotal), /Indica el presupuesto total/)

  const reducido = render(8000)
  assert.match(text(reducido), /Exceso20,00/)
  assert.deepEqual(Array.from(hitos, h => h.importe_centimos), [3000, 7000])
  const deslizador = walk(reducido).find(n => n.props["aria-label"] === "Ajustar importe del hito 2")
  assert.equal(deslizador.props.max, 8000)
  assert.equal(deslizador.props.value, 7000)
  deslizador.props.onChange({ target: { value: "7900" } })
  assert.deepEqual(Array.from(hitos, h => h.importe_centimos), [3000, 5000])
  assert.match(text(render(8000)), /Por repartir0,00/)

  const quitar = walk(render(8000)).find(n => n.props["aria-label"] === "Quitar hito 1")
  quitar.props.onClick()
  const liberado = render(8000)
  assert.match(text(liberado), /Por repartir30,00/)
  walk(liberado).find(n => n.type === "Button" && text(n).startsWith("Asignar el resto")).props.onClick()
  assert.equal(hitos[0].titulo, "Entrega")
  assert.equal(hitos[0].importe_centimos, 8000)
  assert.match(text(render(8000)), /Por repartir0,00/)
})

test("one-time and milestone modes are explicit choices with no automatic charge", () => {
  const selector = harness("components/hitos/plan-hitos-editor.tsx", "ModalidadPagoSelector")
  let modalidad = "unico"
  let tree = selector.render({ value: modalidad, onChange: value => { modalidad = value }, sugerencia: true })
  assert.equal(walk(tree).find(node => node.type === "input" && node.props.value === "unico").props.checked, true)
  walk(tree).find(node => node.type === "input" && node.props.value === "hitos").props.onChange()
  tree = selector.render({ value: modalidad, onChange() {}, sugerencia: true })
  assert.equal(walk(tree).find(node => node.type === "input" && node.props.value === "hitos").props.checked, true)
  assert.match(text(tree), /Publicar no realiza ningún cobro/)
})

test("contracting requires explicit consent and uses the exact reviewed plan version", async () => {
  const calls = []
  const page = harness("app/ofertas/[ofertaId]/plan/page.tsx", "default", {
    aceptarOferta: async (...args) => { calls.push(args); return { error: "El plan ha cambiado." } },
  })
  page.state(0, { oferta_id: "offer-id", rol: "cliente", modalidad_pago: "hitos", precio_centimos: 10000, plan_hitos: baseHitos(), plan_version: 7, plan_estado: "propuesto", plan_aceptado_cliente: false, plan_aceptado_proveedor: true, puede_editar: true })
  page.state(2, false)
  let tree = page.render()
  const contratar = button(tree, "Contratar con este plan")
  assert.equal(contratar.props.disabled, true)
  await contratar.props.onClick()
  assert.equal(calls.length, 0)
  walk(tree).find(node => node.type === "Checkbox").props.onCheckedChange(true)
  tree = page.render()
  await button(tree, "Contratar con este plan").props.onClick()
  assert.deepEqual(calls, [["offer-id", 7]])
  assert.match(text(page.render()), /El plan ha cambiado/)
})

test("provider can accept client changes; rejected plans cannot be accepted without a new proposal", () => {
  const page = harness("app/ofertas/[ofertaId]/plan/page.tsx")
  const plan = { rol: "proveedor", modalidad_pago: "hitos", precio_centimos: 10000, plan_hitos: baseHitos(), plan_version: 3, plan_estado: "propuesto", plan_aceptado_cliente: true, plan_aceptado_proveedor: false, puede_editar: true }
  page.state(0, plan); page.state(2, false)
  assert.ok(button(page.render(), "Aceptar este plan"))
  page.state(0, { ...plan, plan_estado: "rechazado" })
  assert.equal(button(page.render(), "Aceptar este plan"), undefined)
})

test("only the next funded stage can be approved, and certification is required", async () => {
  const calls = []
  const plan = { trabajo_id: "work", titulo: "Reforma", rol: "cliente", modalidad_pago: "hitos", estado: "en_progreso", plan_version: 2, precio_centimos: 10000, propuesta: null,
    puede_editar: true, puede_pagar: true, puede_entregar: false, puede_aprobar: true,
    hitos: baseHitos().map((hito, i) => ({ ...hito, estado: i ? "pendiente" : "entregado", bloqueado: !i, comision_cliente_centimos: hito.importe_centimos / 10 })),
  }
  const page = harness("components/hitos/trabajo-hitos.tsx", "PanelHitosTrabajo", { aprobarHito: async (...args) => { calls.push(args); return { error: "Reintenta la liquidación." } } })
  page.state(0, plan); page.state(1, false)
  let tree = page.render({ trabajoId: "work" })
  assert.equal(walk(tree).some(node => node.props.href?.includes("?hito=")), false, "future stage cannot be charged")
  button(tree, "Aprobar y liberar pago").props.onClick()
  tree = page.render({ trabajoId: "work" })
  assert.equal(button(tree, "Confirmar y liberar").props.disabled, true)
  button(tree, "Confirmar y liberar").props.onClick()
  assert.equal(calls.length, 0)
  walk(tree).find(node => node.type === "Checkbox").props.onCheckedChange(true)
  tree = page.render({ trabajoId: "work" })
  button(tree, "Confirmar y liberar").props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [["work", baseHitos()[0].id]])
  assert.match(text(page.render({ trabajoId: "work" })), /Reintenta la liquidación/)
})

test("both participants can open the contract receipt from the plan, outside the preview", () => {
  for (const rol of ["cliente", "proveedor"]) {
    const page = harness("components/hitos/trabajo-hitos.tsx", "PanelHitosTrabajo")
    const plan = { rol, modalidad_pago: "hitos", precio_centimos: 10000, hitos: [], propuesta: null }
    page.state(0, plan)
    page.state(1, false)
    const receipt = props => walk(page.render(props)).find(node => node.type === "EnlaceJustificante")
    assert.equal(receipt({ trabajoId: "work" }).props.trabajoId, "work")
    assert.equal(receipt({ trabajoId: "work", vistaPrevia: plan }), undefined)
  }
})

test("a partial refund shows the settled service amount rather than the entire milestone", () => {
  const page = harness("components/hitos/trabajo-hitos.tsx", "PanelHitosTrabajo")
  const plan = { trabajo_id: "work", titulo: "Reforma", rol: "cliente", modalidad_pago: "hitos", estado: "en_progreso", plan_version: 2, precio_centimos: 10000, propuesta: null,
    puede_editar: true, puede_pagar: true, puede_entregar: false, puede_aprobar: true,
    hitos: baseHitos().map((hito, i) => ({ ...hito, estado: i ? "pendiente" : "completado", bloqueado: !i, escrow: i ? null : { estado: "completado", base_liquidada_centimos: 1000, reembolso_servicio_centimos: 2000 } })),
  }
  page.state(0, plan); page.state(1, false)
  const tree = page.render({ trabajoId: "work" })
  const resumen = walk(tree).find(node => node.type === "Card" && text(node).startsWith("Servicio aprobado"))
  assert.match(text(resumen), /10,00/)
  assert.doesNotMatch(text(resumen), /30,00/)
  assert.match(text(tree), /Servicio reembolsado: 20,00/)
  assert.match(text(tree), /Liquidado con reembolso/)
})

test("closing an unpaid checkout is scoped to its milestone and cancellation permissions are preserved", async () => {
  const calls = []
  const page = harness("components/hitos/trabajo-hitos.tsx", "PanelHitosTrabajo", { cerrarPagoHito: async (...args) => { calls.push(args); return { error: "El pago se está procesando." } } })
  const plan = { trabajo_id: "work", titulo: "Reforma", rol: "cliente", modalidad_pago: "hitos", estado: "en_progreso", plan_version: 2, precio_centimos: 10000, propuesta: null,
    puede_editar: true, puede_pagar: true, puede_entregar: false, puede_aprobar: true,
    puede_gestionar_cancelacion: true, puede_aceptar_cancelacion: false, cancelacion_estado: "pendiente", cancelacion_parte_solicitante: "proveedor", cancelacion_revision: "revision-7",
    hitos: baseHitos().map((hito, i) => ({ ...hito, estado: "pendiente", bloqueado: !i, escrow: i ? null : { estado: "pendiente" } })),
  }
  page.state(0, plan); page.state(1, false)
  const tree = page.render({ trabajoId: "work" })
  assert.equal(walk(tree).filter(node => node.props.href?.includes("?hito=")).length, 1)
  button(tree, "Cerrar intento de pago").props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [["work", baseHitos()[0].id]])
  const cancelacion = walk(tree).find(node => node.type === "IncidenciasTrabajoEmpresa")
  assert.equal(cancelacion.props.porHitos, true)
  assert.equal(cancelacion.props.puedeAceptarCancelacion, false)
  assert.equal(cancelacion.props.cancelacionRevision, "revision-7")
})

test("stage calendars share the explicit deadline, respect gaps and update after a date or order change", () => {
  const editor = harness("components/hitos/plan-hitos-editor.tsx", "PlanHitosEditor")
  const [primera, ultima] = baseHitos()
  const intermedia = { ...primera, id: randomUUID(), fecha_limite: "" }
  let hitos = [primera, intermedia, ultima]
  const render = fechaFinal => editor.render({ value: hitos, onChange: value => { hitos = value }, totalCentimos: 10000, fechaFinal })
  const campos = tree => walk(tree).filter(n => n.props.type === "date").map(n => n.props)
  let tree = render("2027-01-02")
  assert.match(text(tree), /2 de enero de 2027/)
  assert.deepEqual(campos(tree).map(({min,max}) => [min,max]), [[undefined, "2027-01-02"],["2027-01-01","2027-01-02"],["2027-01-01","2027-01-02"]])
  assert.equal(campos(tree)[2]["aria-invalid"], undefined)
  tree = render("2027-01-01")
  const ultimaFecha = campos(tree)[2]
  assert.equal(ultimaFecha["aria-invalid"], true)
  const ayuda = walk(tree).find(n => n.props.id === ultimaFecha["aria-describedby"])
  assert.match(text(ayuda), /1 de enero de 2027/)
  ultimaFecha.onChange({ target: { value: "2027-01-01" } })
  assert.equal(campos(render("2027-01-01"))[2]["aria-invalid"], undefined)
  assert.equal(campos(render(null))[2].max, undefined)

  hitos = [primera, ultima]
  tree = render(null)
  walk(tree).find(n => n.props["aria-label"] === "Subir hito 2").props.onClick()
  const reordenado = campos(render(null))
  assert.deepEqual(reordenado.map(n => n["aria-invalid"]), [true, true])
  assert.equal(reordenado[1].min, "2027-01-02")
})

test("an offer past the request deadline can be corrected or declined before acceptance and contracting", () => {
  const page = harness("app/ofertas/[ofertaId]/plan/page.tsx")
  const oferta = { rol: "cliente", modalidad_pago: "hitos", precio_centimos: 10000, plan_hitos: baseHitos(), fecha_final: "2027-01-01", plan_version: 3, plan_estado: "propuesto", plan_aceptado_cliente: false, plan_aceptado_proveedor: true, puede_editar: true }
  page.state(0, oferta); page.state(2, false)
  let tree = page.render()
  walk(tree).find(node => node.type === "Checkbox").props.onCheckedChange(true)
  tree = page.render()
  assert.equal(button(tree, "Aceptar este plan").props.disabled, true)
  assert.equal(button(tree, "Contratar con este plan").props.disabled, true)
  assert.equal(button(tree, "No aceptar el plan").props.disabled, false)
  assert.equal(button(tree, "Añadir, quitar o cambiar hitos").props.disabled, false)
  page.state(0, { ...oferta, fecha_final: "2027-01-02" })
  assert.equal(button(page.render(), "Aceptar este plan").props.disabled, false)
  assert.equal(button(page.render(), "Contratar con este plan").props.disabled, false)
})

test("participants can decline an expired work amendment while the agreed milestones remain available", async () => {
  const respuestas = []
  const page = harness("components/hitos/trabajo-hitos.tsx", "PanelHitosTrabajo", {
    responderPlanHitos: async (...args) => { respuestas.push(args); return { error: "El plan ya se ha actualizado." } },
  })
  const hitos = baseHitos()
  const datos = {
    trabajo_id: "trabajo", titulo: "Reforma", rol: "cliente", modalidad_pago: "hitos", estado: "en_progreso", plan_version: 1,
    fecha_final: "2027-01-02", precio_centimos: 10000, puede_editar: true, puede_pagar: true, puede_entregar: false, puede_aprobar: true,
    hitos: hitos.map((hito, i) => ({ ...hito, orden: i + 1, activo: true, estado: "pendiente", bloqueado: false })),
    propuesta: { version: 2, base_version: 1, estado: "pendiente", propuesto_parte: "proveedor", plan_hitos: [hitos[0], { ...hitos[1], fecha_limite: "2027-01-03" }] },
  }
  page.state(0, datos); page.state(1, false)
  const tree = page.render({ trabajoId: "trabajo" })
  assert.equal(button(tree, "Aceptar cambios").props.disabled, true)
  assert.equal(button(tree, "Rechazar cambios").props.disabled, false)
  assert.ok(button(tree, "Añadir o quitar hitos"))
  await button(tree, "Rechazar cambios").props.onClick()
  assert.deepEqual(respuestas, [["trabajo", 2, false]])
  page.state(0, { ...datos, fecha_final: "2027-01-03" })
  assert.equal(button(page.render({ trabajoId: "trabajo" }), "Aceptar cambios").props.disabled, false)
})

test("milestone delivery and change dialogs show and enforce the database message limit", () => {
  for (const [rol, label] of [["cliente", "Pedir cambios"], ["proveedor", "Entregar hito"]]) {
    const plan = { trabajo_id: "work", titulo: "Reforma", rol, modalidad_pago: "hitos", estado: "en_progreso", plan_version: 2, precio_centimos: 10000, propuesta: null,
      puede_entregar: rol === "proveedor", puede_aprobar: rol === "cliente",
      hitos: baseHitos().map((hito, i) => ({ ...hito, estado: i ? "pendiente" : rol === "cliente" ? "entregado" : "financiado", bloqueado: !i })),
    }
    const page = harness("components/hitos/trabajo-hitos.tsx", "PanelHitosTrabajo")
    const render = () => page.render({ trabajoId: "work" })
    page.state(0, plan); page.state(1, false)
    button(render(), label).props.onClick()
    const control = walk(render()).find(node => node.props.id === "hito-mensaje")
    assert.equal(control.props.maxLength, 4000)
    control.props.onChange({ target: { value: "abc" } })
    const hint = walk(render()).find(node => node.props.id === control.props["aria-describedby"])
    assert.equal(text(hint), "3 de 4000 caracteres")
  }
})
