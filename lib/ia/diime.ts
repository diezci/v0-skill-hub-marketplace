import "server-only"

type ConsultaIA = {
  instrucciones: string
  datos: unknown
  esquema: Record<string, unknown>
  nombre: string
}

export async function consultarJsonIA({ instrucciones, datos, esquema, nombre }: ConsultaIA): Promise<unknown> {
  const clave = process.env.OPENAI_API_KEY
  if (!clave) throw new Error("Falta configurar la IA de Diime.")
  const respuesta = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${clave}`, "Content-Type": "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(25_000),
    body: JSON.stringify({
      model: process.env.DIIME_IA_MODELO || "gpt-4.1-mini",
      store: false,
      max_completion_tokens: 3000,
      messages: [
        { role: "system", content: instrucciones },
        { role: "user", content: JSON.stringify(datos) },
      ],
      response_format: { type: "json_schema", json_schema: { name: nombre, strict: true, schema: esquema } },
    }),
  })
  if (!respuesta.ok) throw new Error(`La IA de Diime no está disponible (HTTP ${respuesta.status}).`)
  const resultado = (await respuesta.json()).choices?.[0]
  if (resultado?.finish_reason !== "stop" || resultado.message?.refusal || typeof resultado.message?.content !== "string") {
    throw new Error("La IA no ha devuelto una respuesta completa.")
  }
  return JSON.parse(resultado.message.content)
}
