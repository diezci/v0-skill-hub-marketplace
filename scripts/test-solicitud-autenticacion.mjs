import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { isDeepStrictEqual } from "node:util"
import ts from "typescript"
import * as jsx from "react/jsx-runtime"
import * as z from "zod"
import { AuthRetryableFetchError, AuthSessionMissingError, isAuthRetryableFetchError, isAuthSessionMissingError } from "@supabase/supabase-js"

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8")
function load(path, dependencies) {
  const result = ts.transpileModule(read(path), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    reportDiagnostics: true,
  })
  assert.equal(result.diagnostics.length, 0, path)
  const exports = {}
  new Function("require", "exports", result.outputText)((name) => {
    assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency ${name}`)
    return dependencies[name]
  }, exports)
  return exports
}
const walk = (node) => Array.isArray(node) ? node.flatMap(walk)
  : !node || typeof node !== "object" ? [] : [node, ...walk(node.props?.children)]
const user = { id: "synthetic-registered", is_anonymous: false }
const hitosBorrador = load("lib/hitos-borrador-ui.ts", { zod: z })
const drafts = load("lib/borrador-solicitud.ts", { zod: z, "@/lib/precios": { PRECIO_MAX: 100000 }, "@/lib/hitos-borrador-ui": hitosBorrador })

function requestsNotices(query = "", refresh = () => {}) {
  return load("components/avisos-mis-solicitudes.tsx", {
    "react/jsx-runtime": jsx, "next/link": { default: "Link" },
    "next/navigation": { useSearchParams: () => new URLSearchParams(query), useRouter: () => ({ refresh }) },
    "lucide-react": { LockKeyhole: "Lock", FilePlus2: "File" },
    "@/components/idioma-provider": { useT: () => (key) => key },
    "@/components/ui/button": { Button: "Button" },
    "@/components/ui/card": { Card: "Card", CardContent: "CardContent" },
  })
}

async function requestsPage(result) {
  const { default: Page } = load("app/mis-solicitudes/page.tsx", {
    "react/jsx-runtime": jsx,
    "@supabase/supabase-js": { isAuthSessionMissingError },
    "@/lib/i18n-servidor": { getT: async () => ({ t: (key) => key }) },
    "@/lib/supabase/server": { createClient: async () => result === null ? null : {
      auth: { getUser: async () => { if (result instanceof Error) throw result; return result } },
    } },
    "@/components/avisos-mis-solicitudes": { InicioMisSolicitudes: "Start", ErrorCargaSolicitudes: "Failure" },
    "@/components/mis-solicitudes": { default: "Requests" },
  })
  const panels = walk(await Page()).filter(({ type }) => ["Start", "Requests", "Failure"].includes(type))
  assert.equal(panels.length, 1)
  return panels[0]
}

test("My requests prompts visitors and anonymous sessions to sign in, preserving the destination", async () => {
  for (const result of [
    { data: { user: null }, error: new AuthSessionMissingError() },
    { data: { user: null }, error: null },
    { data: { user: { ...user, is_anonymous: true } }, error: null },
    { data: { user: null }, error: { status: 401 } },
  ]) {
    const panel = await requestsPage(result)
    assert.equal(panel.type, "Start")
    assert.equal(panel.props.sinSesion, true)
  }
  for (const query of ["", "trabajo=123&aspecto=progreso"]) {
    const elements = walk(requestsNotices(query).InicioMisSolicitudes({ sinSesion: true }))
    const links = elements.filter(el => el.type === "Link").map(el => new URL(el.props.href, "https://diime.invalid"))
    assert.deepEqual(links.map(link => link.pathname).sort(), ["/auth/login", "/auth/registro"])
    for (const link of links) assert.equal(link.searchParams.get("next"), query ? `/mis-solicitudes?${query}` : "/mis-solicitudes")
  }
})

test("My requests offers retry when authentication is unavailable", async () => {
  for (const result of [null, new Error("offline"), { data: { user: null }, error: new AuthRetryableFetchError("offline", 503) }]) {
    assert.equal((await requestsPage(result)).type, "Failure")
  }
  let refreshes = 0
  const failure = requestsNotices("", () => refreshes++).ErrorCargaSolicitudes({})
  assert.equal(failure.props.role, "alert")
  walk(failure).find(el => el.type === "Button").props.onClick()
  assert.equal(refreshes, 1)
})

test("My requests loads the registered account and the empty card links directly to the form", async () => {
  const panel = await requestsPage({ data: { user }, error: null })
  assert.equal(panel.type, "Requests")
  assert.equal(panel.key, user.id)
  const elements = walk(requestsNotices().InicioMisSolicitudes({}))
  assert.match(elements.find(el => el.type === "h2").props.children, /no tienes solicitudes/i)
  assert.deepEqual(elements.filter(el => el.type === "Link").map(el => el.props.href), ["/#publicar-demanda"])
})

test("server excludes the questionnaire for visitors, anonymous users and invalid sessions", async () => {
  for (const result of [
    { data: { user: null }, error: null },
    { data: { user: { id: "anonymous", is_anonymous: true } }, error: null },
    { data: { user }, error: { message: "expired" } },
    new Error("authentication unavailable"),
    null,
  ]) {
    const { default: PublicarSolicitud } = load("components/publicar-solicitud.tsx", {
      "react/jsx-runtime": jsx,
      "@/lib/supabase/server": { createClient: async () => result === null ? null : {
        auth: { getUser: async () => { if (result instanceof Error) throw result; return result } },
      } },
      "@/components/solicitud-servicio-form": { default: "Questionnaire" },
      "@/components/solicitud-servicio-acceso": { SolicitudServicioAcceso: "AuthPrompt" },
    })
    assert.equal((await PublicarSolicitud()).type, "AuthPrompt")
  }
})

test("a verified registered session receives a questionnaire scoped to that account", async () => {
  const { default: PublicarSolicitud } = load("components/publicar-solicitud.tsx", {
    "react/jsx-runtime": jsx,
    "@/lib/supabase/server": { createClient: async () => ({ auth: { getUser: async () => ({ data: { user }, error: null }) } }) },
    "@/components/solicitud-servicio-form": { default: "Questionnaire" },
    "@/components/solicitud-servicio-acceso": { SolicitudServicioAcceso: "AuthPrompt" },
  })
  const element = await PublicarSolicitud()
  assert.equal(element.type, "Questionnaire")
  assert.equal(element.key, user.id, "Changing account must create an empty form")
  assert.equal(element.props.usuarioId, user.id)
})

test("access prompt has no fields and both auth options return to the questionnaire", () => {
  const { SolicitudServicioAcceso } = load("components/solicitud-servicio-acceso.tsx", {
    "react/jsx-runtime": jsx, "next/link": { default: "Link" },
    "lucide-react": { LockKeyhole: "Icon" },
    "@/components/idioma-provider": { useT: () => (key) => key },
    "@/components/ui/button": { Button: "Button" },
    "@/components/ui/card": { Card: "Card", CardContent: "CardContent" },
  })
  const elements = walk(SolicitudServicioAcceso({ embedded: true }))
  assert.equal(elements.some((element) => ["form", "input", "textarea", "select"].includes(element.type)), false)
  assert.equal(elements.filter((element) => element.props.id === "publicar-demanda").length, 1)
  const links = elements.filter((element) => element.type === "Link").map((element) => new URL(element.props.href, "https://diime.invalid"))
  assert.deepEqual(links.map((link) => link.pathname), ["/auth/registro", "/auth/login"])
  for (const link of links) assert.equal(link.searchParams.get("next"), "/#publicar-demanda")
})

function fixture(account = user) {
  const states = [], effects = [], cleanups = [], calls = { uploads: [], writes: [], refreshes: 0, pushes: [], toasts: [], validationErrors: [] }
  let cursor = 0, mounted = false, callback, authResult = { data: { user: account }, error: null }
  let recoveryError = null, publicationError = null, failedUploads = new Set()
  const hooks = {
    useRef(initial) { const index = cursor++; if (!(index in states)) states[index] = { current: initial }; return states[index] },
    useState(initial) {
      const index = cursor++
      if (!(index in states)) states[index] = initial
      return [states[index], (value) => { states[index] = typeof value === "function" ? value(states[index]) : value }]
    },
    useEffect(effect) { if (!mounted) effects.push(effect) },
  }
  const supabase = { auth: {
    getUser: async () => authResult,
    onAuthStateChange: (fn) => { callback = fn; return { data: { subscription: { unsubscribe: () => { callback = null } } } } },
  } }
  const controls = (names) => Object.fromEntries(names.map((name) => [name, name]))
  let formValues, schema
  const form = {
    handleSubmit: fn => values => {
      const parsed = schema.safeParse(values)
      if (parsed.success) return fn(parsed.data)
      calls.validationErrors.push(...parsed.error.issues)
    },
    control: {}, formState: { isSubmitted: false },
    reset: value => { if (value) formValues = value }, getValues: () => formValues,
    watch: key => typeof key === "string" ? formValues[key] : ({ unsubscribe() {} }),
    setValue: (key, value) => { formValues[key] = value },
  }
  const { default: Component } = load("components/solicitud-servicio-form.tsx", {
    react: hooks, "react/jsx-runtime": jsx, zod: z,
    "@/components/selector-identidad-empresa": { SelectorIdentidadEmpresa: "Identity" },
    "@/components/idioma-provider": { useT: () => (key, params) => key.replace(/\{(\w+)\}/g, (match, name) => params?.[name] ?? match) },
    "@hookform/resolvers/zod": { zodResolver: value => { schema = value } },
    "react-hook-form": { useForm: ({ defaultValues }) => { formValues ??= defaultValues; return form } },
    "@supabase/supabase-js": { isAuthRetryableFetchError },
    "@/lib/borrador-solicitud": drafts,
    "@/lib/hitos": load("lib/hitos.ts", {}),
    "@/lib/hitos-borrador-ui": hitosBorrador,
    "@/components/hitos/plan-hitos-editor": { ...controls(["ModalidadPagoSelector", "PlanHitosEditor"]), nuevoHito: () => ({
      id: crypto.randomUUID(), titulo: "", fecha_limite: "", criterio_aceptacion: "", importe_centimos: 0,
    }) },
    "@/components/ui/button": controls(["Button"]),
    "@/components/ui/form": controls(["Form", "FormControl", "FormField", "FormItem", "FormLabel", "FormMessage"]),
    "@/components/ui/input": controls(["Input"]), "@/components/ui/textarea": controls(["Textarea"]),
    "@/components/ui/select": controls(["Select", "SelectContent", "SelectItem", "SelectTrigger", "SelectValue"]),
    "@/components/ui/card": controls(["Card", "CardContent"]),
    "@/hooks/use-toast": { toast: (message) => calls.toasts.push(message) },
    "lucide-react": controls(["Send", "Paperclip", "X", "MapPin", "Euro", "Clock"]),
    "@/lib/upload-helpers": { uploadFile: async (file) => { calls.uploads.push(file); return failedUploads.has(file.name) ? null : { url: (globalThis.window?.location?.origin || "https://files.invalid") + "/api/archivos/" + crypto.randomUUID() + "?nombre=" + encodeURIComponent(file.name) } } },
    "@/app/actions/solicitudes": { obtenerSolicitudEnviada: async () => recoveryError ? { error: recoveryError } : ({ data: null, reutilizado: false }), crearSolicitud: async (data) => { calls.writes.push(data); return publicationError ? { error: publicationError } : { data: {} } } },
    "next/navigation": { useRouter: () => ({ refresh: () => { calls.refreshes++ }, push: (href) => calls.pushes.push(href) }) },
    "@/components/select-categoria-jerarquico": controls(["SelectCategoriaJerarquico"]),
    "@/components/selector-fecha-solicitud": controls(["SelectorFechaSolicitud"]),
    "@/components/rango-precio": controls(["RangoPrecio"]),
    "@/lib/precios": { PRECIO_MAX: 100000 },
    "@/lib/urgencias": { esFechaISOValida: () => true, fechaHoyEnEspana: () => "2026-10-12", OPCION_FECHA_EXACTA: "exacta", urgenciaParaFecha: () => "flexible", URGENCIAS: [] },
    "@/lib/provincias": { PROVINCIAS_ES: [] },
    "@/lib/supabase/client": { createClient: () => supabase },
    "@/components/solicitud-servicio-acceso": { SolicitudServicioAcceso: "AuthPrompt" },
  })
  return {
    calls,
    form,
    render() { cursor = 0; let element = Component({ embedded: true, usuarioId: account.id }); effects.splice(0).forEach((effect) => cleanups.push(effect())); const wasMounted = mounted; mounted = true; if (!wasMounted) { cursor = 0; element = Component({ embedded: true, usuarioId: account.id }) }; return element },
    emit(session) { callback("SIGNED_IN", session) },
    setAuth(result) { authResult = result },
    rejectRecovery(message) { recoveryError = message },
    rejectPublication(message) { publicationError = message },
    failUploads(...names) { failedUploads = new Set(names) },
    cleanup() { cleanups.forEach((cleanup) => cleanup?.()); assert.equal(callback, null) },
  }
}

test("logout, anonymous sessions and account changes remove all editable fields immediately", () => {
  for (const session of [null, { user: { ...user, is_anonymous: true } }, { user: { ...user, id: "another-account" } }]) {
    const f = fixture()
    assert.ok(walk(f.render()).some((element) => element.type === "form"))
    f.emit(session)
    assert.equal(f.render().type, "AuthPrompt")
    assert.equal(f.calls.refreshes, 1)
    f.cleanup()
  }
})

test("refreshing the same session keeps the questionnaire available", () => {
  const f = fixture()
  f.render()
  f.emit({ user })
  assert.ok(walk(f.render()).some((element) => element.type === "form"))
  assert.equal(f.calls.refreshes, 0)
  f.cleanup()
})

const values = { modalidadPago: "unico", presupuestoHitos: "", hitos: [], category: "synthetic", title: "Synthetic request", description: "Synthetic test description", location: "Madrid", budget: [50, 100], urgency: "flexible", neededDate: "" }

test("milestone selection preserves both budgets and initializes two phases only once", () => {
  const f = fixture()
  const choose = mode => walk(f.render()).find(node => node.type === "ModalidadPagoSelector").props.onChange(mode)
  f.render()
  f.form.setValue("budget", [75, 300])
  choose("hitos")
  assert.equal(f.form.getValues().presupuestoHitos, "")
  assert.equal(f.form.getValues().hitos.length, 2)
  f.form.setValue("presupuestoHitos", "260,01")
  const phases = f.form.getValues().hitos.map((h, i) => ({ ...h, titulo: `Fase ${i + 1}`, importe_centimos: 13000 + i }))
  f.form.setValue("hitos", phases)
  choose("unico")
  assert.deepEqual(f.form.getValues().budget, [75, 300])
  choose("hitos")
  assert.equal(f.form.getValues().presupuestoHitos, "260,01")
  assert.deepEqual(f.form.getValues().hitos, phases)
  f.form.setValue("hitos", [])
  choose("unico"); choose("hitos")
  assert.deepEqual(f.form.getValues().hitos, [])
  f.cleanup()
})

test("request publication requires the exact explicit cap regardless of the single-payment range", async () => {
  const f = fixture()
  const submit = walk(f.render()).find(node => node.type === "form").props.onSubmit
  const phases = [1030, 2001].map((importe_centimos, i) => ({
    id: crypto.randomUUID(), titulo: `Fase ${i + 1}`, fecha_limite: "", criterio_aceptacion: "", importe_centimos,
  }))
  const milestoneValues = { ...values, modalidadPago: "hitos", hitos: phases }
  for (const total of ["", "30,32", "30.30", "30.310", "1e3", "-1", "100000,01"]) {
    await submit({ ...milestoneValues, presupuestoHitos: total })
    assert.equal(f.calls.writes.length, 0, total)
  }
  assert.equal(f.calls.validationErrors.length, 7)
  await submit({ ...milestoneValues, presupuestoHitos: "30,31" })
  assert.equal(f.calls.writes.length, 1)
  assert.equal(f.calls.writes[0].presupuesto_max, 30.31)
  assert.equal(f.calls.writes[0].presupuesto_min, undefined)
  assert.deepEqual(f.calls.writes[0].hitos_sugeridos, phases)
  f.cleanup()
})

test("publishing enforces the exact work date only when the customer selects a calendar deadline", async () => {
  for (const [urgency, finalDate, expectedWrites] of [["exacta", "2027-02-10", 0], ["exacta", "2027-02-11", 1], ["baja", "2027-02-10", 1]]) {
    const f = fixture()
    const submit = walk(f.render()).find(node => node.type === "form").props.onSubmit
    const hitos = ["", "2027-02-11"].map((fecha_limite, i) => ({
      id: crypto.randomUUID(), titulo: `Fase ${i + 1}`, criterio_aceptacion: "", fecha_limite, importe_centimos: 500,
    }))
    await submit({ ...values, urgency, neededDate: finalDate, modalidadPago: "hitos", presupuestoHitos: "10", hitos })
    assert.equal(f.calls.writes.length, expectedWrites)
    if (expectedWrites) assert.equal(f.calls.writes[0].fecha_necesaria, urgency === "exacta" ? finalDate : undefined)
    else assert.equal(f.calls.validationErrors.flat().some(issue => issue.path[0] === "hitos"), true)
    f.cleanup()
  }
})

test("an over-budget phase in the draft cannot block publishing a single-payment request", async () => {
  const entries = new Map()
  const store = { getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key) }
  const fases = [{ id: crypto.randomUUID(), titulo: "Cifra por corregir", fecha_limite: "", criterio_aceptacion: "", importe_centimos: 100000100 }]
  const valores = { ...values, modalidadPago: "hitos", presupuestoHitos: "100,00", hitos: fases }
  assert.equal(drafts.guardarBorradorSolicitud(store, { usuarioId: user.id, empresaId: null, valores, adjuntos: [] }), true)
  assert.deepEqual(drafts.leerBorradorSolicitud(store, user.id).valores.hitos, fases)
  const f = fixture()
  const submit = walk(f.render()).find(node => node.type === "form").props.onSubmit
  await submit(valores)
  assert.equal(f.calls.writes.length, 0)
  await submit({ ...valores, modalidadPago: "unico" })
  assert.equal(f.calls.writes.length, 1)
  assert.deepEqual(f.calls.writes[0].hitos_sugeridos, [])
  assert.equal(f.calls.writes[0].presupuesto_max, values.budget[1])
  f.cleanup()
})

test("existing milestone drafts keep their phases and never infer a cap from the open range", () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
  const entries = new Map()
  const store = { getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key) }
  const phases = [{ id: crypto.randomUUID(), titulo: "Diseño existente", fecha_limite: "", criterio_aceptacion: "", importe_centimos: 150 }]
  Object.defineProperty(globalThis, "window", { configurable: true, value: { sessionStorage: store } })
  try {
    for (const [oldMax, savedTotal, expected] of [[100000, undefined, ""], [850, undefined, "850"], [850, "", ""], [850, "999,99", "999,99"]]) {
      const valores = { ...values, modalidadPago: "hitos", hitos: phases, budget: [10, oldMax], presupuestoHitos: savedTotal }
      assert.equal(drafts.guardarBorradorSolicitud(store, { usuarioId: user.id, empresaId: null, valores, adjuntos: [] }), true)
      const f = fixture()
      f.render()
      assert.equal(f.form.getValues().presupuestoHitos, expected)
      assert.deepEqual(f.form.getValues().hitos, phases)
      assert.deepEqual(f.form.getValues().budget, [10, oldMax])
      f.cleanup()
    }
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow)
    else delete globalThis.window
  }
})
test("expired or switched sessions cannot upload attachments or publish a filled form", async () => {
  for (const result of [
    { data: { user: null }, error: null },
    { data: { user }, error: { message: "expired" } },
    { data: { user: { ...user, id: "another-account" } }, error: null },
    { data: { user: { ...user, is_anonymous: true } }, error: null },
  ]) {
    const f = fixture()
    const input = walk(f.render()).find((element) => element.type === "input" && element.props.type === "file")
    input.props.onChange({ target: { files: [{ name: "synthetic.png" }] } })
    f.setAuth(result)
    await walk(f.render()).find((element) => element.type === "form").props.onSubmit(values)
    assert.deepEqual(f.calls.uploads, [])
    assert.deepEqual(f.calls.writes, [])
    assert.equal(f.render().type, "AuthPrompt")
    f.cleanup()
  }
})

test("temporary Auth transport failures preserve the form and permit one later publication", async () => {
  for (const status of [0, 503]) {
    const f = fixture()
    const input = walk(f.render()).find((element) => element.type === "input" && element.props.type === "file")
    input.props.onChange({ target: { files: [{ name: "retained-photo.png" }] } })
    f.setAuth({ data: { user: null }, error: new AuthRetryableFetchError("temporary transport failure", status) })
    await walk(f.render()).find((element) => element.type === "form").props.onSubmit(values)
    assert.ok(walk(f.render()).some((element) => element.type === "form"))
    assert.equal(f.calls.refreshes, 0)
    assert.deepEqual(f.calls.uploads, [])
    assert.deepEqual(f.calls.writes, [])
    assert.match(f.calls.toasts[0].description, /Tus datos siguen en el formulario/)
    f.setAuth({ data: { user }, error: null })
    await walk(f.render()).find((element) => element.type === "form").props.onSubmit(values)
    assert.equal(f.calls.uploads.length, 1)
    assert.equal(f.calls.writes.length, 1)
    assert.deepEqual(f.calls.pushes, ["/mis-solicitudes"])
    f.cleanup()
  }
})

test("explicit publication rejections retain their actionable message and preserve the form", async () => {
  for (const stage of ["recovery", "publication"]) {
    const f = fixture(), reason = "Ya no tienes permiso para publicar como esta empresa."
    f.render()
    if (stage === "recovery") f.rejectRecovery(reason)
    else f.rejectPublication(reason)
    await walk(f.render()).find((element) => element.type === "form").props.onSubmit(values)
    assert.equal(f.calls.toasts[0].description, reason)
    assert.ok(walk(f.render()).some((element) => element.type === "form"))
    assert.equal(f.calls.writes.length, stage === "recovery" ? 0 : 1)
    assert.deepEqual(f.calls.pushes, [])
    assert.equal(f.calls.refreshes, 0)
    f.cleanup()
  }
})

test("upload failure names only failed files and retries them without uploading successful files again", async () => {
  const f = fixture(), files = [{ name: "already-uploaded.pdf" }, { name: "failed-photo.png" }, { name: "failed-notes.txt" }]
  const input = walk(f.render()).find((element) => element.type === "input" && element.props.type === "file")
  input.props.onChange({ target: { files } })
  f.failUploads(files[1].name, files[2].name)
  await walk(f.render()).find((element) => element.type === "form").props.onSubmit(values)
  assert.equal(f.calls.writes.length, 0)
  const message = f.calls.toasts.at(-1)
  assert.equal(message.title, "No se pudieron subir los archivos")
  assert.ok(message.description.includes(files[1].name) && message.description.includes(files[2].name))
  assert.equal(message.description.includes(files[0].name), false)
  assert.deepEqual(f.calls.pushes, [])
  f.failUploads()
  await walk(f.render()).find((element) => element.type === "form").props.onSubmit(values)
  assert.deepEqual(files.map((file) => f.calls.uploads.filter((item) => item === file).length), [1, 2, 2])
  assert.equal(f.calls.writes.length, 1)
  assert.equal(new Set(f.calls.writes[0].archivos_adjuntos).size, 3)
  assert.deepEqual(f.calls.pushes, ["/mis-solicitudes"])
  f.cleanup()
})

test("a new login reuses only the same user's exact uploaded bytes and clears references after publishing", async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
  const entries = new Map(), store = { getItem: (key) => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value), removeItem: (key) => entries.delete(key) }
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { origin: "https://diime.invalid" }, sessionStorage: store } })
  const attach = (f, files) => walk(f.render()).find((element) => element.type === "input" && element.props.type === "file").props.onChange({ target: { files } })
  const file = (body) => new File([body], "same-name.pdf", { type: "application/pdf" })
  try {
    for (const variant of ["same", "changed", "another-account"]) {
      entries.clear()
      const first = fixture(); attach(first, [file("old contents")]); first.rejectPublication("No autenticado")
      await walk(first.render()).find((element) => element.type === "form").props.onSubmit(values)
      assert.equal(first.calls.uploads.length, 1)
      const saved = drafts.leerBorradorSolicitud(store, user.id)
      assert.equal(saved.subidas.length, 1)
      const previousUrl = saved.subidas[0].url
      first.cleanup()
      const nextAccount = variant === "another-account" ? { ...user, id: "separate-account" } : user
      const second = fixture(nextAccount); attach(second, [file(variant === "changed" ? "new contents" : "old contents")])
      await walk(second.render()).find((element) => element.type === "form").props.onSubmit(values)
      assert.equal(second.calls.uploads.length, variant === "same" ? 0 : 1)
      assert.equal(second.calls.writes.length, 1)
      assert.equal(second.calls.writes[0].archivos_adjuntos[0] === previousUrl, variant === "same")
      assert.equal(drafts.leerBorradorSolicitud(store, nextAccount.id), null)
      if (variant === "another-account") assert.ok(drafts.leerBorradorSolicitud(store, user.id), "Another account cannot clear the original user's draft")
      second.cleanup()
    }
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow)
    else delete globalThis.window
  }
})

test("registered user can still publish and reaches their requests", async () => {
  const f = fixture()
  await walk(f.render()).find((element) => element.type === "form").props.onSubmit(values)
  assert.equal(f.calls.writes.length, 1)
  assert.deepEqual(f.calls.pushes, ["/mis-solicitudes"])
  f.cleanup()
})

test("direct server action rejects both absent and anonymous users before querying data", async () => {
  for (const usuario of [null, { id: "anonymous", is_anonymous: true }]) {
    const { crearSolicitud } = load("app/actions/solicitudes.ts", {
      "node:util": { isDeepStrictEqual },
      "@/lib/notificaciones-contexto": {}, "@/lib/i18n-servidor": { textoServidor: async (text) => text },
      "@/lib/hitos": load("lib/hitos.ts", {}),
      "@/lib/supabase/admin": {},
      "@/lib/supabase/server": { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: usuario } }) }, from: () => assert.fail("Must not query user data") }) },
      "next/cache": {}, "@/lib/empresas/identidad": {}, "next/server": {}, "./invitaciones": {},
      "@/lib/moderacion": {}, "@/lib/categorias": { CATEGORIAS_SERVICIO_NOMBRES: [] },
      "@/lib/urgencias": {}, "@/lib/precios": {}, "@/lib/historial-contratos": {},
    })
    assert.match((await crearSolicitud({})).error, /No autenticado/)
  }
})
