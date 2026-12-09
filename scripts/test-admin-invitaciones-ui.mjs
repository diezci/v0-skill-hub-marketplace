import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { after, before, test } from "node:test"
import { runInNewContext } from "node:vm"
import { pathToFileURL } from "node:url"
import ts from "typescript"

// Start Next locally. PLAYWRIGHT_PATH and CHROMIUM_PATH can point to an existing browser installation.
const url = new URL("/preview/invitaciones", process.env.DIIME_PREVIEW_LOCAL || "http://127.0.0.1:3200")
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname))
const { chromium } = await import(process.env.PLAYWRIGHT_PATH ? pathToFileURL(process.env.PLAYWRIGHT_PATH).href : "playwright-core")
let browser
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }) })
after(async () => { await browser?.close() })

test("la demostración solo se sirve en desarrollo local o Vercel Preview", async () => {
  const fichero = await readFile(new URL("../app/preview/invitaciones/page.tsx", import.meta.url), "utf8")
  const permiso = await readFile(new URL("../lib/matching/demo-disponible.ts", import.meta.url), "utf8")
  const compilado = ts.transpileModule(fichero, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText
  const compiladoPermiso = ts.transpileModule(permiso, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  for (const [NODE_ENV, VERCEL_ENV, disponible] of [
    ["development", undefined, true], ["production", "preview", true], ["production", undefined, false],
    ["production", "production", false], ["development", "production", false],
  ]) {
    const exports = {}, habilitacion = {}
    runInNewContext(compiladoPermiso, { exports: habilitacion, process: { env: { NODE_ENV, VERCEL_ENV } } })
    runInNewContext(compilado, { exports, process: { env: { NODE_ENV, VERCEL_ENV } }, require(nombre) {
      if (nombre === "next/navigation") return { notFound() { throw new Error("404") } }
      if (nombre === "react/jsx-runtime") return { jsx: componente => componente }
      if (nombre === "./demo") return { DemoInvitaciones: "demo" }
      if (nombre === "@/lib/matching/demo-disponible") return habilitacion
      assert.fail(nombre)
    } })
    if (disponible) assert.equal(exports.default(), "demo")
    else assert.throws(exports.default, /404/)
  }
})

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`administración de invitaciones a ${viewport.width}px con bandeja aislada`, async () => {
    const context = await browser.newContext({ viewport, locale: "es-ES", serviceWorkers: "block" })
    const solicitudesAjenas = [], errores = []
    await context.route("**/*", route => {
      const request = route.request(), destino = new URL(request.url())
      if (destino.origin !== url.origin || request.method() !== "GET") {
        solicitudesAjenas.push([request.method(), destino.origin, destino.pathname])
        return route.abort()
      }
      return route.continue()
    })
    try {
      const page = await context.newPage()
      page.on("pageerror", e => errores.push(e.message))
      const res = await page.goto(url.href, { waitUntil: "networkidle" })
      assert.equal(res.status(), 200)
      await page.getByRole("heading", { name: "Invitaciones externas", exact: true }).waitFor()
      await page.getByText("Demostración con datos ficticios", { exact: true }).waitFor()
      const conPuesto = page.locator("article").filter({ has: page.getByRole("heading", { name: "Reparar una fuga en la cocina" }) })
      const vacia = page.locator("article").filter({ has: page.getByRole("heading", { name: "Pintar las paredes de un salón" }) })
      const bandeja = page.getByRole("region", { name: "Bandeja de prueba" })
      const mensaje = "Hola, queremos solicitar presupuesto para reparar la fuga. Gracias por vuestra ayuda."
      await conPuesto.getByText("1 de 3 proveedores avisados", { exact: true }).waitFor()
      await vacia.getByText("3 plazas sin candidato", { exact: true }).waitFor()
      // The form is server rendered; wait for its first React interaction before editing.
      await vacia.getByRole("button", { name: "Añadir contacto profesional" }).click()
      await vacia.getByRole("button", { name: "Cancelar", exact: true }).click()
      await conPuesto.getByLabel("Asunto", { exact: true }).fill("Revisión del presupuesto")
      await conPuesto.getByLabel("Cuerpo del correo").fill(mensaje)
      await conPuesto.getByText("Vista previa del correo", { exact: true }).click()
      await conPuesto.locator("details[open]").getByText("Revisión del presupuesto", { exact: true }).waitFor()
      await conPuesto.getByRole("button", { name: "Guardar borrador" }).click()
      await page.getByText("Borrador guardado.", { exact: true }).waitFor()
      assert.equal(await bandeja.locator("article").count(), 0)
      await conPuesto.getByRole("button", { name: "Enviar correo", exact: true }).click()
      await bandeja.getByRole("heading", { name: "Revisión del presupuesto" }).waitFor()
      assert.ok((await bandeja.innerText()).includes(mensaje))
      await conPuesto.getByText("2 de 3 proveedores avisados", { exact: true }).waitFor()
      await vacia.getByRole("button", { name: "Añadir contacto profesional" }).click()
      await vacia.getByLabel("Nombre profesional o de empresa").fill("Pintura de Prueba")
      await vacia.getByLabel("Correo profesional").fill("info@pintura.example")
      await vacia.getByLabel("Página pública donde aparece el correo").fill("https://pintura.example/servicios")
      await vacia.getByLabel("Servicio que ofrece en esta zona").fill("Pinta paredes de viviendas en Valencia.")
      await vacia.getByRole("button", { name: "Añadir contacto", exact: true }).click()
      await vacia.getByRole("button", { name: "Enviar correo", exact: true }).click()
      await bandeja.getByText("Para info@pintura.example", { exact: true }).waitFor()
      assert.equal(await bandeja.locator("article").count(), 2)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      await page.reload({ waitUntil: "networkidle" })
      assert.equal(await bandeja.locator("article").count(), 0)
      assert.deepEqual(errores, [])
      assert.deepEqual(solicitudesAjenas, [], "la demo no consulta terceros, Supabase ni acciones reales")
    } finally { await context.close() }
  })
}
