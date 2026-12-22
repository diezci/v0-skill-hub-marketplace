import { mkdirSync, writeFileSync, renameSync } from "node:fs"
import { randomUUID } from "node:crypto"

const modos = ["--piloto", "--completo"]
const [modo] = process.argv.slice(2)
if (!modos.includes(modo) || process.argv.length !== 3) {
  console.log("Uso: node scripts/qa-privada/flujo/ejecutar.mjs --piloto | --completo")
  process.exit(modo === "--help" ? 0 : 2)
}
process.umask(0o077)
const ruta = ".build/qa-privada"
mkdirSync(ruta, { recursive: true })
const id = randomUUID().slice(0, 8)
const inicio = Date.now()
function informe(datos) {
  const archivo = ruta + "/resumen-" + id
  const resultado = { modo: modo.slice(2), segundos: Math.round((Date.now() - inicio) / 1000), ...datos }
  writeFileSync(archivo + ".part", JSON.stringify(resultado, null, 2))
  renameSync(archivo + ".part", archivo + ".json")
  console.log(archivo + ".json", JSON.stringify(resultado))
}
function seguro(error) {
  let mensaje = String(error.message).split("\n")[0]
  for (const [k, v] of Object.entries(process.env)) {
    if (v && /KEY|SECRET|TOKEN|PASSWORD/.test(k)) mensaje = mensaje.replaceAll(v, "[oculto]")
  }
  return mensaje.replace(/\S+@\S+|(?:eyJ|sk_|whsec_|cs_|acct_)\S+|[\da-f-]{32,}/gi, "[oculto]").slice(0, 200)
}

try {
  const { verificarEntorno, lote } = await import("./local.mjs")
  await verificarEntorno()
  const { preparar, crearRevisor, desactivarRevisor, registrar, acreditar, publicar, ofertar, contratar } =
    await import("./mercado.mjs")
  const { cerrar } = await import("./recorridos.mjs")
  const { conciliar } = await import("./conciliacion.mjs")
  const casos = preparar(modo === "--piloto", id)
  const revisor = await crearRevisor()
  let resultado
  try {
    await lote("Altas", casos, registrar)
    await lote("Acreditación y cuenta de cobro", casos, (caso) => acreditar(caso, revisor))
    const { comprobarPerfil } = await import("./perfil.mjs")
    await comprobarPerfil(casos[0].p)
    await lote("Solicitudes", casos, publicar)
    await lote("Ofertas", casos, ofertar)
    await lote("Contratos", casos, contratar)
    // Datos privados para el navegador local. El informe nunca incluye estas credenciales.
    const guardar = (nombre, datos) =>
      writeFileSync(ruta + "/" + nombre + ".json", JSON.stringify(datos), { flag: "wx", mode: 0o600 })
    guardar(
      "cuentas",
      casos.flatMap((t) => [t.c.ficha, t.p.ficha]),
    )
    guardar(
      "solicitudes",
      casos.map((t) => ({ ...t.solicitud, n: t.indice })),
    )
    guardar(
      "contratos",
      casos.map((t) => ({ ...t.trabajo, n: t.indice })),
    )
    await lote("Ejecución y cierre", casos, (caso) => cerrar(caso, revisor))
    resultado = await conciliar(casos)
  } finally {
    await desactivarRevisor(revisor)
  }
  informe({ correcto: true, perfil_502_recuperado: true, ...resultado })
} catch (error) {
  informe({ correcto: false, error: seguro(error) })
  process.exitCode = 1
}
