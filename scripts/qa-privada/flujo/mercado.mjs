import assert from "node:assert/strict"
import { randomUUID as uid, createHash } from "node:crypto"
import { act, ok, cuenta, db, leer, sql } from "./local.mjs"
const cities = ["Madrid", "Barcelona", "Málaga", "Valencia", "Sevilla"]
const jobs = [
  [
    "Fontanería",
    "Sustituir la grifería del baño",
    "Retirar el grifo antiguo y colocar un monomando nuevo. Es importante comprobar que no haya fugas.",
  ],
  [
    "Carpintería",
    "Ajustar tres puertas interiores",
    "Las tres puertas rozan la tarima y habría que rebajarlas, lijarlas y revisar todas las bisagras.",
  ],
  [
    "Pintura y decoración",
    "Pintar el salón y el pasillo",
    "Hay pequeñas grietas que reparar antes de pintar de blanco. La vivienda está amueblada.",
  ],
  [
    "Electricidad",
    "Renovar enchufes de la cocina",
    "Quisiera renovar las tomas de corriente y dejar instalados dos puntos de luz con sus interruptores.",
  ],
  [
    "Albañilería",
    "Reparar el muro del patio",
    "Necesito reparar un tramo de ladrillo deteriorado y rematar el muro exterior con mortero.",
  ],
]
const people = [
  "Lucía",
  "Bruno",
  "Marina",
  "Nicolás",
  "Julia",
  "Óscar",
  "Elena",
  "Inés",
  "Luis",
  "Valeria",
  "Rubén",
  "Olga",
  "Iván",
  "Pablo",
  "Álex",
  "Lola",
  "Leo",
  "Carmen",
  "Daniel",
  "Álvaro",
]

// El número de caso define el recorrido. El índice distingue a los usuarios de ambas series.
const piloto = [1, 136, 221, 251, 263, 361, 371, 372, 381, 391, 401, 481]
export function preparar(corto, run) {
  const numeros = corto ? piloto : Array.from({ length: 1000 }, (_, i) => i + 1)
  const casos = numeros.map((indice, i) => {
    const n = ((indice - 1) % 500) + 1
    const zona = corto ? Math.floor(i / 2) : indice - 1
    return {
      indice,
      n,
      run,
      group: Math.floor((indice - 1) / 25) % 4,
      city: cities[Math.floor(zona / 5) % 5],
      oficio: zona % 5,
    }
  })
  for (const [i, t] of casos.entries()) {
    t.rival = casos[corto ? i ^ 1 : i + (t.group % 2 === 0 ? 25 : -25)]
    assert.ok(t.rival !== t && t.rival.city === t.city && t.rival.oficio === t.oficio)
  }
  sql(
    "insert into categorias(nombre) values " +
      jobs.map(([name]) => "('" + name + "')").join(",") +
      " on conflict do nothing",
  )
  return casos
}

export async function crearRevisor() {
  const email = "local-revisor-" + uid() + "@example.test",
    password = uid() + "T2?"
  const { user } = await leer(
    db.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { nombre: "Pruebas", apellido: "Revisión simulada" },
    }),
  )
  const revisor = cuenta()
  revisor.id = await revisor.login(email, password)
  assert.equal(revisor.id, user.id)
  await leer(db.from("profiles").update({ es_admin: true }).eq("id", user.id).eq("email", email).select("id").single())
  return revisor
}
export async function desactivarRevisor(revisor) {
  await leer(db.from("profiles").update({ es_admin: false }).eq("id", revisor.id).select("id").single())
}

async function alta(t, prof) {
  const { indice, run, city, group, oficio } = t
  const category = jobs[oficio][0]
  const n = indice + (prof ? 1000 : 0),
    i = n + 1000
  const nombre = people[(n - 1) % people.length]
  const apellido =
    "Ensayo " +
    String.fromCharCode(65 + (Math.floor((n - 1) / 20) % 26)) +
    String.fromCharCode(65 + Math.floor((n - 1) / 520))
  const email = "sim-" + run + "-" + n + "@example.test",
    password = uid() + "aQ3!"
  const c = cuenta()
  const form = {
    nombre,
    apellido,
    email,
    password,
    tipoEntidad: "particular",
    documento: String(i).padStart(8, "0") + "TRWAGMYFPDXBNJZSQVHLCKE"[i % 23],
    telefono: "+34 " + String(600000000 + i),
    ubicacion: city,
    aceptaTerminos: true,
    confirmaMayoriaEdad: true,
    next: prof ? "/mi-perfil?completar=profesional" : "/mis-solicitudes",
  }
  const data = ok(await act(c, "registrarUsuario", [form], "/auth/registro"))

  c.id = data.user.id
  c.ficha = {
    id: c.id,
    n: indice,
    rol: prof ? "profesional" : "cliente",
    email,
    password,
    nombre,
    apellido,
    completo: true,
    city,
    category,
    group,
  }
  const sesion = await c.supabase.auth.getUser()
  if (!sesion.data.user) assert.equal(await c.login(email, password), c.id)
  else assert.equal(sesion.data.user.id, c.id)
  if (prof) {
    const info = {
      titulo: "Especialista en " + category,
      bio:
        "Ofrezco servicios de " +
        category.toLowerCase() +
        " para viviendas en " +
        city +
        ". Me encargo de las mediciones y la ejecución.",
      habilidades: [category],
      categorias_interes: [category],
      provincias_cobertura: [city],
      anos_experiencia: 2 + (n % 20),
      tarifa_por_hora: 25 + (n % 35),
      presupuesto_min_interes: [null, 200, 350, 1000][group],
      presupuesto_max_interes: [400, 600, 800, null][group],
    }
    ok(await act(c, "actualizarPerfil", [info], "/mi-perfil"))
    t.identidad = { nombre, apellido, documento: form.documento, category, city }
  }
  return c
}
export async function registrar(t) {
  t.c = await alta(t, false)
  t.p = await alta(t, true)
}

export async function acreditar(t, reviewer) {
  const c = t.p,
    a = t.identidad
  const documentos = []
  for (const categoria of ["identidad", "cualificacion"]) {
    const id = uid(),
      nombre = categoria + "-simulada.pdf",
      url = "acreditacion://" + id,
      body = "Documento de prueba local de " + categoria + " " + id
    await leer(
      db.rpc("registrar_documento_acreditacion_profesional", {
        p_id: id,
        p_usuario_id: c.id,
        p_categoria: categoria,
        p_storage_path: c.id + "/" + id + ".pdf",
        p_nombre: nombre,
        p_bytes: Buffer.byteLength(body),
        p_sha256: createHash("sha256").update(body).digest("hex"),
      }),
    )
    documentos.push({ categoria, nombre, url })
  }

  const p = {
    tipoProveedor: "particular",
    nombreLegal: a.nombre + " " + a.apellido,
    nif: a.documento,
    domicilioFiscal: "Vía de Pruebas, " + t.indice + " en " + a.city,
    actividad: a.category,
    cualificacion: "Formación simulada para ensayo de " + a.category,
    documentos,
    consentimiento: true,
  }
  ok(await act(c, "solicitarVerificacionProfesional", ["Simulación local con documentos ficticios", p], "/mi-perfil"))
  const s = await leer(
    reviewer.supabase
      .from("solicitudes_verificacion_profesional")
      .select("actualizada_at")
      .eq("profesional_id", c.id)
      .single(),
  )
  await leer(
    reviewer.supabase.rpc("revisar_acreditacion_profesional", {
      p_profesional_id: c.id,
      p_estado: "verificado",
      p_comentario_publico: "Simulación local",
      p_nota_interna: "Comprobación de identidad y cualificación simulada, solo para datos sintéticos locales.",
      p_actualizada_at: s.actualizada_at,
      p_identidad_comprobada: true,
      p_cualificacion_comprobada: true,
      p_representacion_comprobada: false,
    }),
  )
  const dest = "acct_QAlocal" + c.id.replaceAll("-", "")
  await leer(
    db.rpc("registrar_cuenta_stripe_proveedor", {
      p_profesional_id: c.id,
      p_account_id: dest,
      p_version_esperada: 1,
      p_tipo_esperado: "particular",
    }),
  )
  await leer(
    db.rpc("actualizar_estado_cuenta_stripe", {
      p_profesional_id: c.id,
      p_account_id: dest,
      p_empresa_esperada: null,
      p_onboarding: true,
      p_transferencias: true,
      p_payouts: true,
      p_requisitos: [],
    }),
  )
}

function plan(precio) {
  return ["Preparación y materiales", "Ejecución y revisión"].map((titulo, i) => ({
    titulo,
    id: uid(),
    fecha_limite: new Date(Date.now() + (i ? 30 : 14) * 86400000).toISOString().slice(0, 10),
    criterio_aceptacion: i
      ? "Revisión final con el cliente y limpieza de la zona"
      : "Material disponible y medidas revisadas",
    importe_centimos: precio * (i ? 60 : 40),
  }))
}

export async function publicar(t) {
  const { n, indice, oficio, city, group, c } = t
  const [category, titulo, descripcion] = jobs[oficio]
  const idempotency_key = uid()
  const [min, max] = [
    [100, 350],
    [200, 500],
    [380, 650],
    [500, 850],
  ][group]
  const hitos = n >= 401
  const form = {
    idempotency_key,
    titulo: titulo + " en " + city + " · vivienda " + indice,
    descripcion:
      descripcion +
      " " +
      [
        "Nos viene bien por la mañana.",
        "Tenemos flexibilidad de fechas.",
        "Preferimos una visita previa por la tarde.",
        "Podemos facilitar el acceso toda la semana.",
      ][group],
    categoria_id: category,
    ubicacion: city === "Málaga" && n % 2 === 0 ? "Malaga" : city,
    presupuesto_min: min,
    presupuesto_max: max,
    urgencia: ["media", "alta", "baja", "urgente"][n % 4],
    modalidad_pago: hitos ? "hitos" : "unico",
    hitos_sugeridos: hitos ? plan(max) : [],
  }
  const send = () => act(c, "crearSolicitud", [form], "/")
  const results = await Promise.all(n % 5 === 0 ? [send(), send()] : [send()])
  for (const x of results) {
    const data = ok(x)
    assert.equal(data.cliente_id, c.id)
    assert.equal(data.id, idempotency_key)
    assert.ok(data.categoria_id)
    t.solicitud = data
  }
}

export async function ofertar(t) {
  const s = t.solicitud
  t.ofertas = []
  for (const [i, actor] of [t, t.rival].entries()) {
    const p = actor.indice,
      c = actor.p
    const precio = [245, 310, 525, 545][t.group] + i * 25 + (p % 12)
    const propuesta = {
      solicitud_id: s.id,
      precio,
      tiempo_estimado: 2 + (p % 5),
      unidad_tiempo: "dias",
      descripcion: i
        ? "Puedo hacer una visita previa esta semana. Incluyo el montaje, las pruebas y la retirada del material sobrante."
        : "He revisado la solicitud. Incluyo la compra de materiales, la ejecución completa y la limpieza final.",
      acepta_gastos: true,
      materiales_incluidos: "Herramientas y materiales básicos",
      modalidad_pago: s.modalidad_pago,
      plan_hitos: s.modalidad_pago === "hitos" ? plan(precio) : [],
    }
    const submit = () => act(c, "crearOferta", [propuesta], "/demandas")
    const responses = await Promise.all(i === 0 && t.n % 5 === 0 ? [submit(), submit()] : [submit()])
    const good = responses.filter((r) => r.data?.id)

    if (!good.length) throw Error(responses[0].error)
    assert.equal(good.length, 1)
    const o = ok(good[0])
    assert.equal(o.profesional_id, c.id)
    assert.equal(o.solicitud_id, s.id)
    t.ofertas.push(o)
  }
}

export async function contratar(caso) {
  const {
    c,
    p,
    n,
    solicitud: s,
    ofertas: [elegido, otro],
  } = caso
  const accept = (o) => act(c, "aceptarOferta", [o.id, o.plan_version], "/mis-solicitudes")
  const row = { n }
  if ((n >= 201 && n <= 240) || n % 10 === 0) {
    const ask = act(
      c,
      "crearConversacion",
      [
        {
          otroUsuarioId: elegido.profesional_id,
          solicitudId: s.id,
          mensajeInicial: "¿En qué fecha podríamos comenzar los trabajos?",
        },
      ],
      "/demandas",
    )
    const answer = act(
      p,
      "crearConversacion",
      [
        {
          otroUsuarioId: s.cliente_id,
          solicitudId: s.id,
          mensajeInicial: "Podemos empezar la semana próxima si te viene bien.",
        },
      ],
      "/demandas",
    )
    const [x, y] = (await Promise.all([ask, answer])).map(ok)
    assert.equal(x.id, y.id)
    row.previo = x.id
  }
  if (n >= 51 && n <= 70) {
    ok(await act(c, "rechazarOferta", [otro.id], "/mis-solicitudes"))
    row.rechazada = true
  }
  const retry = n % 10 === 1
  const res = await Promise.all(retry ? [accept(elegido), accept(elegido)] : [accept(elegido)])
  const t = ok(res[0])
  if (retry) {
    assert.equal(ok(res[1]).id, t.id)
    row.reintento = true
  }
  assert.equal(t.estado, "pendiente_pago")
  assert.equal(t.profesional_id, elegido.profesional_id)
  assert.equal(t.precio_acordado, elegido.precio)
  if (n % 10 === 2 && !(n >= 51 && n <= 70)) {
    const r = await accept(otro)
    assert.ok(r.error)
    row.segunda_bloqueada = r.error
  }

  caso.trabajo = {
    ...row,
    id: t.id,
    cliente_id: t.cliente_id,
    profesional_id: t.profesional_id,
    solicitud_id: t.solicitud_id,
    oferta_id: t.oferta_id,
    precio_acordado: t.precio_acordado,
    modalidad_pago: t.modalidad_pago,
  }
  assert.equal(t.cliente_id, c.id)
  assert.equal(t.profesional_id, p.id)
  assert.equal(t.solicitud_id, s.id)
  assert.equal(t.oferta_id, elegido.id)
}
