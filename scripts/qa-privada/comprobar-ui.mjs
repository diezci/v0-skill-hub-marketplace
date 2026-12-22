// Verificación posterior al cierre. El navegador solo puede abrir la copia local.
// No guardar capturas, trazas, datos de las cuentas ni errores crudos de Playwright.
import { readFileSync, writeFileSync } from "node:fs"

const [modo, filtro] = process.argv.slice(2)
const piloto = [1, 361, 371, 372]
const casos = modo === "--completo" ? [...piloto, ...piloto.map(n => n + 500)]
  : filtro ? filtro.replace(/^--casos=/, "").split(",").map(Number) : piloto
if (!["--piloto", "--completo"].includes(modo) || process.argv.length > 4 ||
    (filtro !== undefined && (modo !== "--piloto" || !/^--casos=\d+(,\d+)*$/.test(filtro) ||
      casos.some(n => !piloto.includes(n)) || new Set(casos).size !== casos.length))) {
  console.log("Uso: node scripts/qa-privada/comprobar-ui.mjs --piloto [--casos=1,361,371,372] | --completo")
  process.exit(modo === "--help" ? 0 : 2)
}

const app = "http://127.0.0.1:3747", auth = "http://127.0.0.1:56321"
const datos = nombre => JSON.parse(readFileSync(`.build/qa-privada/${nombre}.json`, "utf8"))
const texto = async locator => (await locator.innerText()).replace(/\s+/g, " ").trim()
const uuid = id => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)

async function comprobar(browser, cuentas, contratos, n, rol) {
  const resultado = { caso: "T" + String(n).padStart(4, "0"), rol, controles: {} }
  const cliente = rol === "cliente", tipo = (n - 1) % 500 + 1
  const cancelado = tipo === 361 || tipo === 371
  const control = (nombre, valor) => { resultado.controles[nombre] = Boolean(valor) }
  let contexto, fase = "datos"
  try {
    const cuenta = cuentas.find(c => c.n === n && c.rol === rol)
    const contrato = contratos.find(c => c.n === n)
    if (!cuenta?.completo || !cuenta.email.endsWith("@example.test") || !cuenta.password ||
        !uuid(contrato.id) || !uuid(contrato.solicitud_id) || cuenta.id !== contrato[rol + "_id"]) throw Error()

    fase = "navegador"
    contexto = await browser.newContext({
      locale: "es-ES", reducedMotion: "reduce", serviceWorkers: "block",
      viewport: { width: cliente === (n <= 500) ? 390 : 1366, height: 920 },
    })
    await contexto.route("**/*", ruta => [app, auth].includes(new URL(ruta.request().url()).origin)
      ? ruta.continue() : ruta.abort())
    await contexto.routeWebSocket("**/*", ws => {
      if (new URL(ws.url()).origin === auth.replace("http:", "ws:")) ws.connectToServer()
      else void ws.close()
    })
    const page = await contexto.newPage()
    page.setDefaultTimeout(30_000)
    page.setDefaultNavigationTimeout(60_000)
    let erroresJS = 0
    page.on("pageerror", () => { erroresJS++ })
    await page.addLocatorHandler(page.locator('[data-cookie-decision="rechazadas"]'), b => b.click())
    await page.addLocatorHandler(page.locator("#diime-bienvenida[open]"), d => d.locator("button[data-cerrar-bienvenida]").click())
    await page.addLocatorHandler(page.locator("[data-diime-celebracion=true]"), d => d.locator('button[aria-label="Cerrar"]').first().click(), { noWaitAfter: true })
    const abrir = nombre => page.locator("button").filter({ has: page.getByText(nombre, { exact: true }) }).first().click()

    fase = "acceso"
    const panel = cliente ? "/mis-solicitudes" : "/mis-trabajos"
    const next = "?next=" + encodeURIComponent(panel)
    await page.goto(app + "/auth/login" + next, { waitUntil: "domcontentloaded" })
    await page.locator(`main a[href="/auth/registro${next}"]`).first().waitFor()
    await page.locator("#email").fill(cuenta.email)
    await page.locator("#password").fill(cuenta.password)
    await page.locator("main form button[type=submit]").click()
    await page.waitForURL(app + panel, { waitUntil: "domcontentloaded" })
    await page.locator("h1").filter({ hasText: cliente ? "Mis Solicitudes" : "Gestión de Proyectos" }).waitFor()
    control("sesion", (await contexto.cookies()).some(c => /^sb-.+-auth-token(\.\d+)?$/.test(c.name)))

    const factura = `/trabajos/${contrato.id}/factura`
    if (tipo === 371 || tipo === 372) {
      fase = "mediacion"
      await abrir(cliente ? "Disputas" : "En disputa · retenido")
      const tarjeta = page.locator('[id^="disputa-"]').filter({ has: page.locator(`a[href="${factura}"]`) })
      const decision = tarjeta.getByText("Decisión del equipo de Diime", { exact: true })
      await decision.waitFor()
      const fallo = await texto(decision.locator("xpath=following-sibling::p[1]"))
      control("rol_correcto", (await texto(tarjeta)).includes(cliente === cancelado ? "Resuelta a tu favor" : "Resuelta en tu contra"))
      control("decision", fallo.includes(cancelado ? "canceló la contratación antes del pago" : "la contratación quedó pendiente de pago"))
      control("sin_movimiento", fallo.includes("La decisión no movió dinero.") && !/reembolsado|liberado el pago/i.test(fallo))
    }

    fase = "historial"
    await abrir(cliente ? "Historial" : cancelado ? "Cancelados" : "Completados · total cobrado (neto)")
    const ficha = page.locator(cliente && !cancelado ? "#solicitud-" + contrato.solicitud_id : "#trabajo-" + contrato.id)
    await ficha.waitFor()
    const historial = await texto(ficha)
    if (tipo === 1) {
      control("entrega", historial.includes("Servicio terminado.") && !historial.includes("está pendiente de confirmación del cliente"))
      if (cliente) control("valoracion", historial.includes("Valorado"))
    }
    if (!cliente) control("cobro", historial.includes(cancelado ? "Cancelado sin pago" : "Pago recibido:") && !historial.includes("Esperando pago del cliente"))

    fase = "justificante"
    const respuesta = await page.goto(app + factura, { waitUntil: "domcontentloaded" })
    const documento = await texto(page.locator(".diime-justificante"))
    control("documento", respuesta?.status() === 200 && page.url() === app + factura)
    if (cancelado) {
      control("cancelado_sin_pago", documento.includes("Estado del pago: Cancelado sin pago") && documento.includes("No se ha cobrado al cliente"))
      control("sin_deuda", !/pendiente de pago|Neto previsto|Desglose previsto|Total pagado por el cliente/i.test(documento))
    } else {
      control("pago_liberado", documento.includes("Pagado · liberado al profesional") && !documento.includes("Cancelado sin pago"))
      control("desglose", documento.includes(cliente ? "Total pagado por el cliente" : "Neto a percibir por el profesional"))
    }
    control("javascript", erroresJS === 0)
  } catch {
    resultado.fallo = fase
  } finally {
    await contexto?.close()
  }
  return resultado
}

let browser, fase = "configuración local"
try {
  if (process.env.NEXT_PUBLIC_SITE_URL !== app || process.env.NEXT_PUBLIC_SUPABASE_URL !== auth ||
      !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) throw Error()
  fase = "datos de simulación"
  const cuentas = datos("cuentas"), contratos = datos("contratos")
  fase = "inicio de Chromium"
  const { chromium } = await import(process.env.DIIME_PLAYWRIGHT_MODULE || "playwright")
  browser = await chromium.launch({ executablePath: process.env.DIIME_CHROMIUM_EXECUTABLE_PATH })
  fase = "comprobaciones"
  const sesiones = []
  for (const n of casos) {
    const pareja = await Promise.all(["cliente", "profesional"].map(rol => comprobar(browser, cuentas, contratos, n, rol)))
    sesiones.push(...pareja)
    console.log("Playwright · sesiones revisadas", sesiones.length, "/", casos.length * 2)
  }
  const fallos = sesiones.filter(s => s.fallo || Object.values(s.controles).includes(false))
  writeFileSync(".build/qa-privada/ui.json", JSON.stringify({ correcto: !fallos.length, sesiones }, null, 2) + "\n")
  console.log("Playwright · sesiones correctas", sesiones.length - fallos.length, "/", sesiones.length)
  for (const s of fallos) console.error(s.caso, s.rol, s.fallo || Object.keys(s.controles).filter(k => !s.controles[k]).join(", "))
  if (fallos.length) process.exitCode = 1
} catch {
  console.error("Playwright · fallo de " + fase)
  process.exitCode = 1
} finally {
  await browser?.close()
}
