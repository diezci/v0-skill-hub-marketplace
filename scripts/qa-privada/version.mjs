import { setTimeout as pausa } from "node:timers/promises"
const sha = process.env.GITHUB_SHA
if (!/^[a-f0-9]{40}$/.test(sha)) throw Error("Falta la revisión de GitHub.")
for (let intento = 0; intento < 30; intento++) {
  const res = await fetch("https://www.diime.es/api/version", {
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12000),
  }).catch(() => null)
  if (res?.ok && (await res.json()).sha === sha) {
    const respuesta = await fetch("https://www.diime.es/admin/pruebas", {
      redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(15000),
    })
    const html = await respuesta.text()
    // Next can stream the initial layout with HTTP 200 before notFound().
    const bloqueado = [401,403,404].includes(respuesta.status) ||
      (respuesta.status === 200 && html.includes("NEXT_HTTP_ERROR_FALLBACK;404"))
    if (!bloqueado || html.includes("diime-qa-privada.yml")) throw Error("No se pudo confirmar la privacidad del panel.")
    console.log("Panel privado inaccesible sin sesión")
    console.log("La versión publicada coincide con la simulación", sha)
    process.exit(0)
  }
  await pausa(10000)
}
throw Error("La versión publicada en www.diime.es no coincide con esta revisión.")
