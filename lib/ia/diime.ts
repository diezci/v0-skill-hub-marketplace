import "server-only"

type ConsultaIA = {
  instrucciones: string
  datos: unknown
  esquema: Record<string, unknown>
  nombre: string
}

export async function consultarJsonIA({ instrucciones, datos, esquema, nombre }: ConsultaIA): Promise<unknown> {
  const claveOpenAI = process.env.OPENAI_API_KEY
  const claveGemini = process.env.GEMINI_API_KEY
  if (!claveOpenAI && !claveGemini) throw new Error("Falta configurar la IA de Diime.")

  const contexto = JSON.stringify(datos)
  const modeloGemini = process.env.DIIME_GEMINI_MODELO || "gemini-flash-latest"
  const url = claveOpenAI
    ? "https://api.openai.com/v1/chat/completions"
    : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modeloGemini)}:generateContent`
  const cabeceras = new Headers({ "Content-Type": "application/json" })
  if (claveOpenAI) cabeceras.set("Authorization", `Bearer ${claveOpenAI}`)
  else cabeceras.set("x-goog-api-key", claveGemini!)

  const respuesta = await fetch(url, {
    method: "POST",
    headers: cabeceras,
    cache: "no-store",
    signal: AbortSignal.timeout(25_000),
    body: JSON.stringify(claveOpenAI ? {
      model: process.env.DIIME_IA_MODELO || "gpt-4.1-mini",
      store: false,
      max_completion_tokens: 3000,
      messages: [
        { role: "system", content: instrucciones },
        { role: "user", content: contexto },
      ],
      response_format: { type: "json_schema", json_schema: { name: nombre, strict: true, schema: esquema } },
    } : {
      systemInstruction: { parts: [{ text: instrucciones }] },
      contents: [{ role: "user", parts: [{ text: contexto }] }],
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: esquema, maxOutputTokens: 8192 },
    }),
  })
  if (!respuesta.ok) throw new Error(`La IA de Diime no está disponible (HTTP ${respuesta.status}).`)
  const resultado = await respuesta.json()
  const opcion = resultado.choices?.[0]
  const candidato = resultado.candidates?.[0]
  const contenido = claveOpenAI
    ? opcion?.finish_reason === "stop" && !opcion.message?.refusal && opcion.message?.content
    : candidato?.finishReason === "STOP" && candidato.content?.parts
      ?.filter((parte: { thought?: boolean; text?: string }) => !parte.thought && typeof parte.text === "string")
      .map((parte: { text: string }) => parte.text).join("")
  if (typeof contenido !== "string" || !contenido.trim()) throw new Error("La IA no ha devuelto una respuesta completa.")
  return JSON.parse(contenido)
}
