import { procesarMatching } from "@/lib/matching/procesar"

export const dynamic = "force-dynamic"
export const maxDuration = 300

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "No autorizado" }, { status: 401 })
  }
  const inicio = Date.now()
  let procesados = 0
  let pendientes = 0
  // Leave enough time for a complete search and provider delivery before timeout.
  while (Date.now() - inicio < 140_000 && procesados < 30) {
    const resultado = await procesarMatching()
    if (!resultado.procesado) break
    procesados++
    if (!resultado.success) pendientes++
  }
  return Response.json({ procesados, pendientes })
}
