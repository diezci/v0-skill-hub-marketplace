import { validarEntornoQA } from "../../../lib/qa-privada.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { createClient } from "@supabase/supabase-js"
import { actionClient } from "../../e2e/http-action-client.mjs"

export const app = "http://127.0.0.1:3747"
const auth = "http://127.0.0.1:56321"
export const banco = "http://127.0.0.1:3750"
const manifestPath = ".next/server/server-reference-manifest.json"
const {
  NEXT_PUBLIC_SITE_URL,
  NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: anonKey,
  SUPABASE_SERVICE_ROLE_KEY: service,
} = process.env
assert.ok(
  NEXT_PUBLIC_SITE_URL === app && NEXT_PUBLIC_SUPABASE_URL === auth,
  "Se requieren la aplicación y Supabase locales",
)
assert.ok(anonKey && service && service !== anonKey, "Faltan las dos credenciales de Supabase local")
validarEntornoQA(process.env, "simulator")

// La restricción también cubre las llamadas del SDK de Supabase y los destinos de redirección.
const originalFetch = globalThis.fetch
globalThis.fetch = (input, init = {}) => {
  const u = new URL(input instanceof Request ? input.url : input)
  assert.ok([app, auth, banco].includes(u.origin) && !u.username && !u.password, "Destino de red no local")
  const signal = AbortSignal.timeout(60000)
  return originalFetch(input, {
    ...init,
    redirect: init.redirect === "manual" ? "manual" : "error",
    signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal,
  })
}

export const db = createClient(auth, service, { auth: { persistSession: false, autoRefreshToken: false } })
export const cuenta = () => actionClient({ baseUrl: app, supabaseUrl: auth, anonKey, manifestPath })
export async function leer(q) {
  const { data, error } = await q
  if (error) throw new Error("Error local de Supabase " + (error.code || error.status || "sin código"))
  return data
}

export function sql(q) {
  return execFileSync(
    "docker",
    [
      "--host=unix:///var/run/docker.sock",
      "exec",
      "-i",
      "diime-qa-pg",
      "psql",
      "-U",
      "postgres",
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-Atq",
    ],
    { input: q, encoding: "utf8", timeout: 30000, maxBuffer: 16000000, stdio: ["pipe", "pipe", "pipe"] },
  ).trim()
}
export function rows(q) {
  return JSON.parse(sql("begin read only; select coalesce(json_agg(t),'[]') from (" + q + ") t; rollback;"))
}
export const acciones = {}
export async function act(actor, name, args, route) {
  acciones[name] = (acciones[name] || 0) + 1
  const { value } = await actor.call(name, args, { route })
  assert.ok(value, "Respuesta vacía de " + name)
  return value
}
export function ok(res) {
  if (res.error) throw new Error(res.error)
  return res.data ?? res.success
}

export async function lote(etapa, items, fn, limite = 6) {
  let siguiente = 0,
    hechos = 0,
    fallo
  const resultados = new Array(items.length)
  async function worker() {
    while (!fallo && siguiente < items.length) {
      const indice = siguiente++
      try {
        resultados[indice] = await fn(items[indice])
        hechos++
        if (hechos % 100 === 0 || hechos === items.length) console.log(etapa, hechos + "/" + items.length)
      } catch (error) {
        fallo ??= new Error(etapa + " en caso " + items[indice].indice + " · " + error.message, { cause: error })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, limite) }, worker))
  if (fallo) throw fallo
  return resultados
}

export async function verificarEntorno() {
  assert.ok(readFileSync(".next/BUILD_ID", "utf8").trim())
  const manifest = Object.values(JSON.parse(readFileSync(manifestPath, "utf8")).node)
  for (const name of ["registrarUsuario", "crearSolicitud", "crearOferta", "pagarHito", "resolverDisputa"]) {
    assert.equal(
      manifest.filter((r) => r.exportedName === name).length,
      1,
      "Acción ausente o ambigua en el build local " + name,
    )
  }
  const login = await fetch(app + "/auth/registro")
  assert.equal(login.status, 200)
  await login.arrayBuffer()
  const health = await fetch(auth + "/auth/v1/health")
  assert.equal(health.status, 200)
  await health.arrayBuffer()
  const api = await fetch(banco + "/qa/totals")
  assert.equal(api.status, 200)
  const totals = await api.json()
  assert.ok(
    totals.currency === "eur" && totals.counts.sessions === 0 && totals.paid === 0,
    "Reinicia el emulador local antes de repetir",
  )
  assert.equal(
    sql(
      "select (select count(*) from auth.users)+(select count(*) from solicitudes)+(select count(*) from trabajos)+(select count(*) from transacciones_escrow)",
    ),
    "0",
    "Se necesita una base local vacía",
  )
}
