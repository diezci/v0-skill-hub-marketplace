import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import ts from "typescript"

const codigo = ts.transpileModule(readFileSync("lib/ia/diime.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const consulta = { nombre: "borrador", instrucciones: "Redacta un borrador", datos: { provincia: "Madrid" },
  esquema: { type: "object", properties: { asunto: { type: "string" } }, required: ["asunto"], additionalProperties: false } }

function ejecutar(env, fetch) {
  const modulo = { exports: {} }
  new Function("require", "module", "exports", "process", "fetch", codigo)(() => ({}), modulo, modulo.exports, { env }, fetch)
  return modulo.exports.consultarJsonIA(consulta)
}

test("Gemini usa la clave de servidor existente y exige una respuesta estructurada completa", async () => {
  const salida = await ejecutar({ GEMINI_API_KEY: "prueba" }, async (url, opciones) => {
    assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent")
    assert.equal(opciones.headers.get("x-goog-api-key"), "prueba")
    assert.equal(opciones.headers.has("Authorization"), false)
    const peticion = JSON.parse(opciones.body)
    assert.deepEqual(peticion.generationConfig.responseJsonSchema, consulta.esquema)
    assert.deepEqual(JSON.parse(peticion.contents[0].parts[0].text), consulta.datos)
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [
      { thought: true, text: "metadato del proveedor" }, { text: '{"asunto":"Madrid"}' },
    ] } }] })
  })
  assert.deepEqual(salida, { asunto: "Madrid" })
})

test("OpenAI mantiene el contrato previo y una respuesta incompleta nunca genera un borrador", async () => {
  const salida = await ejecutar({ OPENAI_API_KEY: "prueba", GEMINI_API_KEY: "otra" }, async (url, opciones) => {
    assert.equal(new URL(url).hostname, "api.openai.com")
    assert.equal(opciones.headers.get("Authorization"), "Bearer prueba")
    assert.equal(opciones.headers.has("x-goog-api-key"), false)
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: '{"asunto":"Diime"}' } }] })
  })
  assert.deepEqual(salida, { asunto: "Diime" })
  await assert.rejects(ejecutar({ GEMINI_API_KEY: "prueba" }, async () => Response.json({
    candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "{}" }] } }],
  })), /completa/)
  await assert.rejects(ejecutar({}, () => assert.fail("No debe llamar al modelo")), /configurar/)
})
