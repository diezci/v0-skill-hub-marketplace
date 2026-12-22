// Run only in a clean checkout. Keep private Next, Docker and browser state out
// of the published site and out of GitHub logs/artifacts.
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { spawn, execFileSync } from "node:child_process"
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, closeSync } from "node:fs"
import { parseEnv } from "node:util"
import { setTimeout as sleep } from "node:timers/promises"
import { validarEntornoQA, sitioLocal } from "../../lib/qa-privada.mjs"

const [modo] = process.argv.slice(2)
if (!["--piloto", "--completo"].includes(modo)) throw Error("Indica --piloto o --completo.")
const raiz = "scripts/qa-privada/"
const dir = ".build/qa-privada"
const next = "node_modules/next/dist/bin/next"
if (!existsSync(next) || !process.env.DIIME_PLAYWRIGHT_MODULE)
  throw Error("Faltan dependencias de Next o Playwright.")
if (readdirSync(".").some((name) => /^\.env($|\.)/.test(name) && name !== ".env.example"))
  throw Error("Usa una copia limpia del repositorio, sin archivos .env.")
if (existsSync(".next") || existsSync(dir)) throw Error("Se requiere una copia limpia sin .next ni estados de QA.")
process.umask(0o077)
mkdirSync(".build", { recursive: true })
mkdirSync(dir)

const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  LANG: "C.UTF-8",
  NODE_ENV: "production",
  NEXT_TELEMETRY_DISABLED: "1",
  NEXT_PUBLIC_APPLE_LOGIN: "false",
  DIIME_PRIVATE_QA: "simulator",
  DIIME_STRIPE_SECRET_KEY: "sk_test_local_" + randomBytes(32).toString("hex"),
  DIIME_STRIPE_WEBHOOK_SECRET: "whsec_" + randomBytes(32).toString("hex"),
}
const procesos = new Set()
function iniciar(nombre, comando, args, extra = {}) {
  const descriptor = openSync(dir + "/" + nombre + ".log", "w")
  const hijo = spawn(comando, args, { env: { ...env, ...extra }, stdio: ["ignore", descriptor, descriptor] })
  closeSync(descriptor)
  procesos.add(hijo)
  hijo.once("exit", () => procesos.delete(hijo))
  return hijo
}
async function tarea(nombre, comando, args, extra) {
  console.log("Iniciando " + nombre)
  const [code] = await once(iniciar(nombre, comando, args, extra), "exit")
  if (code !== 0) throw Error("Ha fallado " + nombre + ". Consulta el registro privado en " + dir)
}
async function esperar(url, hijo) {
  for (let i = 0; i < 80 && hijo.exitCode === null; i++) {
    await sleep(350)
    try {
      const r = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(3000) })
      await r.arrayBuffer()
      if (r.status === 200) return
    } catch {
      /* el servicio está arrancando */
    }
  }
  throw Error("El servicio local no está listo. Comprueba los registros privados.")
}
let provisionado = false
let fin
async function detener() {
  for (const hijo of procesos) hijo.kill("SIGTERM")
  await Promise.all([...procesos].map((h) => Promise.race([once(h, "exit"), sleep(3500, null, { ref: false })])))
  for (const hijo of procesos) hijo.kill("SIGKILL")
  if (provisionado) execFileSync("python3", [raiz + "infra/detener.py"], { stdio: "inherit", env })
}
function cerrar() {
  return (fin ??= detener())
}
for (const senal of ["SIGINT", "SIGTERM"])
  process.once(senal, async () => {
    await cerrar()
    process.exit(1)
  })

try {
  await tarea("infra", "python3", [raiz + "infra/iniciar.py"])
  provisionado = true
  const local = parseEnv(readFileSync(dir + "/app.env", "utf8"))
  for (const nombre of [
    "NEXT_PUBLIC_SITE_URL",
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    "SUPABASE_SERVICE_ROLE_KEY",
  ])
    env[nombre] = local[nombre]
  validarEntornoQA(env, "simulator")
  const banco = iniciar("simulador", "node", [raiz + "simulador.mjs"])
  await esperar("http://127.0.0.1:3750/qa/totals", banco)
  await tarea(
    "build",
    "node",
    [next, "build"],
    process.env.DIIME_QA_FUENTES_LOCALES === "1"
      ? { NEXT_FONT_GOOGLE_MOCKED_RESPONSES: process.cwd() + "/" + raiz + "fuentes.cjs" }
      : {},
  )
  const app = iniciar("web", "node", [next, "start", "--hostname", "127.0.0.1", "--port", "3747"])
  await esperar(sitioLocal + "/auth/registro", app)
  await tarea("flujo", "node", [raiz + "flujo/ejecutar.mjs", modo])
  const resumen = JSON.parse(
    readFileSync(dir + "/" + readdirSync(dir).find((n) => /^resumen-[0-9a-f]+\.json$/.test(n)), "utf8"),
  )
  if (!resumen.correcto) throw Error("No se pudo conciliar el recorrido.")
  console.log("Conciliación correcta", modo)
  await tarea("pantallas", "node", [raiz + "comprobar-ui.mjs", modo], {
    DIIME_PLAYWRIGHT_MODULE: process.env.DIIME_PLAYWRIGHT_MODULE,
    DIIME_CHROMIUM_EXECUTABLE_PATH: process.env.DIIME_CHROMIUM_EXECUTABLE_PATH,
  })
  console.log("Pruebas privadas superadas. Se conservan únicamente los recuentos en los informes de CI.")
} finally {
  await cerrar()
  // The runner owns this new directory. Drop the sessions and the emulated ledger.
  for (const name of readdirSync(dir)) {
    if (!/^(resumen-[a-f0-9]+|ui)\.json$/.test(name) && !name.endsWith(".log"))
      rmSync(dir + "/" + name, { force: true })
  }
}
