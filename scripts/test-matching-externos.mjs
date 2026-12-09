import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import ts from "typescript"

function modulo(archivo, deps = {}, mundo = {}) {
  const salida = ts.transpileModule(readFileSync(new URL("../" + archivo, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports = {}
  const require = (nombre) => {
    assert(Object.hasOwn(deps, nombre), nombre)
    return deps[nombre]
  }
  new Function("require", "exports", ...Object.keys(mundo), salida)(require, exports, ...Object.values(mundo))
  return exports
}

const servicio = "Fontanería"
const provincia = "Madrid"
const resultados = (...results) => ({ type: "search", web: { results } })
const empresa = {
  url: "https://www.fontaneria-del-sur.es/madrid",
  title: "Fontanería del Sur",
  description: "Ofrecemos fontanería en Madrid. Pida un presupuesto a nuestro equipo.",
}
const contacto = {
  url: "https://fontaneria-del-sur.es/contacto",
  description: "Presupuestos: <strong>contacto&#64;fontaneria-del-sur.es</strong>.",
}
const seleccion = { proveedores: [{ indice: 0, oferta: 1, zona: 1 }] }
const prueba = { categoria: servicio, ubicacion: provincia, limite: 3 }

function simular({ respuestas = [], seleccionar = () => seleccion, enviar = () => ({ data: { id: "correo-prueba" } }), env = {} } = {}) {
  const busquedas = [], consultas = [], entregas = []
  const externos = modulo("lib/matching/externos.ts", {
    "server-only": {},
    "@/lib/categorias": modulo("lib/categorias.ts"),
    "@/lib/provincias": modulo("lib/provincias.ts"),
    "@/lib/ia/diime": { consultarJsonIA: (p) => { consultas.push(p); return seleccionar(p) } },
    resend: { Resend: class {
      emails = { send: (...args) => { entregas.push(args); return enviar() } }
    } },
  }, {
    process: { env: { BRAVE_SEARCH_API_KEY: "prueba", RESEND_API_KEY: "prueba", ...env } },
    fetch: async (url, opciones) => {
      assert.equal(url.origin + url.pathname, "https://api.search.brave.com/res/v1/web/search")
      assert.equal(opciones.redirect, "error")
      assert.equal(opciones.headers["X-Subscription-Token"], "prueba")
      const simulada = respuestas[busquedas.length]
      busquedas.push(url.searchParams.get("q"))
      assert(simulada, "consulta inesperada")
      return simulada instanceof Response ? simulada : Response.json(simulada)
    },
  })
  return { ...externos, busquedas, consultas, entregas }
}

test("busca el servicio y provincia, corrobora el buzón con la web del negocio y conserva sus fuentes", async () => {
  const proveedor = simular({ respuestas: [resultados(empresa), resultados(contacto)] })
  const lista = await proveedor.buscarProveedoresExternos({ ...prueba, ubicacion: "Calle Privada 26, Madrid", titulo: "Encargo secreto" })
  assert.equal(lista.length, 1)
  assert.equal(lista[0].email, "contacto@fontaneria-del-sur.es")
  assert.equal(lista[0].fuenteUrl, contacto.url)
  assert.match(lista[0].evidencia, /Ofrecemos fontanería en Madrid/)
  assert.match(lista[0].evidencia, /www\.fontaneria-del-sur\.es\/madrid/)
  assert.match(proveedor.busquedas[0], /Fontanería.*Madrid/)
  assert.match(proveedor.busquedas[1], /site:fontaneria-del-sur\.es/)
  assert.doesNotMatch(JSON.stringify([proveedor.busquedas, proveedor.consultas]), /Privada|Encargo secreto|contacto@/)
  assert.equal(proveedor.entregas.length, 0)
})

test("deduplica empresas y descarta citas irrelevantes e índices inventados incluso si los ofrece la IA", async () => {
  const pagina = { ...empresa, extra_snippets: ["Escríbenos a info@fontaneria-del-sur.es."] }
  const independiente = { url: "https://profesional-2.es", description: "Fontaneros en Madrid: info@profesional-2.es" }
  const externo = simular({ respuestas: [resultados(pagina, pagina, independiente)],
    seleccionar: () => ({ proveedores: [
      { indice: 0, oferta: 2, zona: 1 }, { indice: 20, oferta: 0, zona: 0 },
      { indice: 1, oferta: 0, zona: 9 }, ...seleccion.proveedores, ...seleccion.proveedores,
    ] }),
  })
  const lista = await externo.buscarProveedoresExternos(prueba)
  assert.deepEqual(lista.map((p) => p.email), ["info@fontaneria-del-sur.es"])
})

test("rechaza afiliados, correos personales, ajenos o inferidos, artículos y resultados sin cobertura verificada", async () => {
  const inv = [
    { url: "https://portal-talleres.es", extra_snippets: ["contacto@otro-taller.es"] },
    { url: "https://fontaneria-del-sur.es/servicios", extra_snippets: ["maria@fontaneria-del-sur.es"] },
    { url: "https://noticias-servicios.es/blog/fontaneria", extra_snippets: ["info@noticias-servicios.es"] },
    { url: "http://127.0.0.1:8000", extra_snippets: ["info@probandoweb.es"] },
    { url: "https://paginasamarillas.es/perfil", extra_snippets: ["info@paginasamarillas.es"] },
    { url: "https://fontaneria-del-sur.es@localhost", extra_snippets: [] },
  ].map((p) => ({ ...empresa, ...p }))
  inv.push({ url: "https://servicios-levante.es", description: "Fontanería en Madridanos. info@servicios-levante.es" })
  const sinContacto = simular({ respuestas: [resultados(...inv), resultados({ url: "https://tercero.es/contacto", description: "info@fontaneria-del-sur.es" })] })
  assert.deepEqual(await sinContacto.buscarProveedoresExternos(prueba), [])
  assert.equal(sinContacto.consultas.length, 0)
})

test("una solicitud sin subcategoría solo envía al buscador un servicio de catálogo y la provincia", async () => {
  const pagina = { ...empresa, extra_snippets: ["info@fontaneria-del-sur.es"] }
  const proveedor = simular({ respuestas: [resultados(pagina)],
    seleccionar: (p) => p.nombre === "servicio_del_encargo" ? { servicio } : seleccion,
  })
  const requisitos = "Cambiar la válvula de retorno. Email: personal@ejemplo.es, tel. 612 345 678, https://privado.es/contrato"
  const lista = await proveedor.buscarProveedoresExternos({ ...prueba, categoria: "Otros", requisitos })
  assert.equal(lista[0].email, "info@fontaneria-del-sur.es")
  assert.doesNotMatch(JSON.stringify(proveedor.busquedas), /válvula|privado|612|personal/)
  assert.match(proveedor.consultas[1].datos.requisitos, /válvula de retorno/)
  assert.doesNotMatch(proveedor.consultas[1].datos.requisitos, /personal|612|privado.es/)
  const inventada = simular({ seleccionar: () => ({ servicio: "Servicio arbitrario de la IA" }) })
  assert.deepEqual(await inventada.buscarProveedoresExternos({ ...prueba, categoria: "Otros", requisitos }), [])
  assert.equal(inventada.busquedas.length, 0)
})

test("los campos fuera del catálogo nunca llegan al buscador", async () => {
  const proveedor = simular()
  for (const p of [{ categoria: "Encargo no publicado" }, { ubicacion: "Calle Privada 10" }, { ubicacion: "Madrid, Toledo" }, { categoria: "Otros" }, { limite: 0 }]) {
    assert.deepEqual(await proveedor.buscarProveedoresExternos({ ...prueba, ...p }), [])
  }
  assert.equal(proveedor.busquedas.length, 0)
})

test("una caída del proveedor se distingue de una búsqueda sin contactos", async () => {
  const caido = simular({ respuestas: [new Response("", { status: 429 })] })
  await assert.rejects(caido.buscarProveedoresExternos(prueba), /429/)
  const vacio = simular({ respuestas: [{ type: "search" }] })
  assert.deepEqual(await vacio.buscarProveedoresExternos(prueba), [])
  const sinClave = simular({ env: { BRAVE_SEARCH_API_KEY: "" } })
  await assert.rejects(sinClave.buscarProveedoresExternos(prueba), /BRAVE_SEARCH_API_KEY/)
})

const solicitudId = "aa000000-0000-4000-8000-000000000001"
const tokenBaja = "aa000000-0000-4000-8000-000000000002"
const invitacionId = "aa000000-0000-4000-8000-000000000003"
const invitacion = { categoria: servicio, ubicacion: "Calle Secreta 17, Madrid", solicitudId, tokenBaja, invitacionId, email: "INFO@TALLER-VERDE.ES" }

test("Resend usa un envío idempotente, registro con retorno a la demanda y baja de un clic", async () => {
  const proveedor = simular()
  assert.equal(await proveedor.enviarInvitacionExterna(invitacion), "correo-prueba")
  assert.equal(await proveedor.enviarInvitacionExterna(invitacion), "correo-prueba")
  const [mensaje, opciones] = proveedor.entregas[0]
  assert.deepEqual(proveedor.entregas[1], proveedor.entregas[0])
  assert.equal(mensaje.to, "info@taller-verde.es")
  assert.match(opciones.idempotencyKey, new RegExp(invitacionId))
  assert.match(mensaje.headers["List-Unsubscribe"], new RegExp(tokenBaja))
  assert.equal(mensaje.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click")
  assert.match(decodeURIComponent(mensaje.text), new RegExp("/auth/registro\\?next=/demandas\\?solicitud=" + solicitudId))
  assert.doesNotMatch(mensaje.text, /Secreta/)
  await assert.rejects(proveedor.enviarInvitacionExterna({ ...invitacion, email: "maria@taller-verde.es" }))
  await assert.rejects(proveedor.enviarInvitacionExterna({ ...invitacion, tokenBaja: "manipulado" }))
  const rechazo = simular({ enviar: () => ({ error: { name: "rate_limit" } }) })
  await assert.rejects(rechazo.enviarInvitacionExterna(invitacion), /Resend/)
})

test("las vistas previas del correo no dan de baja y el POST confirma después de la escritura", async () => {
  const llamadas = []
  const ruta = modulo("app/api/invitaciones-externas/baja/[token]/route.ts", {
    "@/lib/supabase/admin": { createAdminClient: () => ({ rpc: (...args) => { llamadas.push(args); return { error: null } } }) },
  })
  const contexto = { params: Promise.resolve({ token: tokenBaja }) }
  const get = await ruta.GET(null, contexto)
  assert.equal(get.status, 200)
  assert.match(await get.text(), /form method="post"/)
  assert.equal(get.headers.get("referrer-policy"), "no-referrer")
  assert.equal((await ruta.POST(null, { params: Promise.resolve({ token: "no" }) })).status, 400)
  assert.deepEqual(llamadas, [])
  assert.equal((await ruta.POST(null, contexto)).status, 200)
  assert.deepEqual(llamadas, [["baja_invitaciones_matching", { p_token: tokenBaja }]])
  const sinBD = modulo("app/api/invitaciones-externas/baja/[token]/route.ts", {
    "@/lib/supabase/admin": { createAdminClient: () => null },
  })
  assert.equal((await sinBD.POST(null, contexto)).status, 503)
})
