import assert from "node:assert/strict"
import { act, ok, db, leer } from "./local.mjs"
import { abrir, cobrar, confirmar, financiar } from "./pagos.mjs"
import { resolverBanco } from "./banco.mjs"
import { resolverDisputa } from "./disputas.mjs"
import { cerrarHitos } from "./hitos.mjs"

const estado = (id) => leer(db.from("trabajos").select("estado,cancelacion_revision").eq("id", id).single())
const accion = async (actor, name, args, path = "/mis-solicitudes") => ok(await act(actor, name, args, path))
const entregar = (p, id, mensaje) => accion(p, "marcarTrabajoEntregado", [id, mensaje, []], "/mis-trabajos")
const liberar = (c, id) => accion(c, "confirmarTrabajoCompletado", [id])

async function soporte({ c, p, n, trabajo: { id } }, admin) {
  const quien = n % 2 ? c : p,
    retirada = n % 3 === 0
  const ticket = await accion(
    quien,
    "crearIncidencia",
    [
      {
        asunto: "Consulta sobre el expediente del trabajo",
        descripcion:
          "Solicito que soporte revise los datos mostrados en el historial del encargo ya finalizado y confirme el cierre.",
        categoria: ["perfil", "pago", "tecnico"][n % 3],
        prioridad: "media",
        trabajo_id: id,
      },
    ],
    "/incidencias",
  )
  if (retirada) await accion(quien, "retirarIncidencia", [ticket.id], "/incidencias")
  else {
    await accion(admin, "actualizarIncidencia", [ticket.id, { estado: "en_revision" }], "/admin/incidencias")
    await accion(
      admin,
      "actualizarIncidencia",
      [
        ticket.id,
        {
          estado: "resuelta",
          notas_admin: "Se comprueba el historial de la prueba y se confirma el cierre del trabajo.",
        },
      ],
      "/admin/incidencias",
    )
  }
  const result = await accion(quien, "obtenerMisIncidencias", [], "/incidencias")
  let check = result.find((x) => x.id === ticket.id)
  if (!check && retirada) check = await leer(db.from("incidencias").select("estado").eq("id", ticket.id).single())
  assert.equal(check?.estado, retirada ? "retirada" : "resuelta")
}

async function plazos({ c, p, n, trabajo: t }, admin) {
  const { id } = t,
    vence = n <= 370
  const revisar = () => accion(admin, "revisarPlazosWorkflow", [[id]], "/admin/operaciones")
  if (!vence) await entregar(p, id, "Finalizado el servicio solicitado. Quedo a la espera de la revisión del cliente.")
  assert.equal((await revisar()).revisados, 0)
  assert.equal((await estado(id)).estado, vence ? "pendiente_pago" : "entregado")
  // Avanzamos el reloj de este contrato únicamente. La aplicación decide si debe actuar.
  const fecha = new Date(Date.now() - (vence ? 16 : 8) * 86400000).toISOString()
  await leer(
    db
      .from("trabajos")
      .update({ [vence ? "created_at" : "fecha_entrega"]: fecha })
      .eq("id", id)
      .select("id")
      .single(),
  )
  const res = await revisar()
  assert.equal(res.errores.length, 0)
  assert.equal(res[vence ? "caducados" : "recordatorios"], 1)
  const otra = await revisar()
  assert.equal(otra.recordatorios + otra.caducados + otra.errores.length, 0)
  const tipo = vence ? "contrato_caducado" : "entrega_sin_respuesta"
  const avisos = await leer(
    db.from("notificaciones").select("usuario_id").eq("tipo", tipo).eq("metadata->>trabajo_id", id),
  )
  assert.deepEqual(avisos.map((a) => a.usuario_id).sort(), [p.id, c.id].sort())
  const pagos = await leer(
    db.from("transacciones_escrow").select("estado").eq("trabajo_id", id).neq("estado", "cancelado"),
  )
  if (vence) {
    assert.equal(pagos.length, 0)
    assert.equal(
      (await leer(db.from("solicitudes").select("estado").eq("id", t.solicitud_id).single())).estado,
      "abierta",
    )
    const borrado = await act(c, "eliminarSolicitud", [t.solicitud_id], "/mis-solicitudes")
    assert.match(borrado.error || "", /historial contractual/)
  } else {
    assert.equal(pagos[0].estado, "fondos_retenidos")
    assert.equal((await estado(id)).estado, "entregado")
    await liberar(c, id)
  }
  assert.equal((await estado(id)).estado, vence ? "cancelado" : "completado")
  return vence ? "caducidad_impago" : "recordatorio_entrega"
}

async function mediar({ c, p, n, trabajo: t }, admin) {
  const { id } = t
  const dispute = await leer(db.from("disputas").select("id,estado").eq("trabajo_id", id).single())
  const late = await act(
    admin,
    "resolverDisputa",
    [
      {
        disputa_id: dispute.id,
        resolucion: "parcial",
        monto_reembolso: 20,
        nota: "El cliente pide el estudio de una devolución parcial sin haber pagado.",
      },
    ],
    "/admin/disputas",
  )
  assert.ok(late.error)
  const resolucion = n % 2 ? "cliente" : "proveedor"
  await accion(
    admin,
    "resolverDisputa",
    [
      {
        disputa_id: dispute.id,
        resolucion,
        nota: "Tras revisar el historial no hay pago en custodia. Se resuelve la mediación y se cierra el contrato.",
      },
    ],
    "/admin/disputas",
  )
  if (resolucion === "proveedor") {
    assert.equal((await estado(id)).estado, "pendiente_pago")
    await confirmar(await cobrar(await abrir(c, t)))
    await entregar(p, id, "Tras el acuerdo, he realizado el trabajo y revisado los detalles con el cliente.")
    await liberar(c, id)
    assert.equal((await estado(id)).estado, "completado")
  } else assert.equal((await estado(id)).estado, "cancelado")
  return "mediacion_sin_pago"
}

async function cancelar(caso, admin) {
  const { c, p, n, trabajo: t } = caso
  const { id } = t,
    first = n % 2 ? p : c,
    second = n % 2 ? c : p
  const sesion = n >= 391 ? await abrir(c, t) : null
  if (n >= 211 && n <= 220) {
    const chat = await accion(
      c,
      "crearConversacion",
      [
        {
          otroUsuarioId: p.id,
          trabajoId: id,
          mensajeInicial: "¿Podemos revisar las fechas de inicio de este trabajo?",
        },
      ],
      "/demandas",
    )
    assert.notEqual(t.previo, chat.id)
  }
  await accion(first, "solicitarCancelacion", [id, "Cambios en el horario y en las fechas de ejecución."])
  if (n <= 220) {
    await accion(first, "retirarSolicitudCancelacion", [id])
    const chat = await leer(db.from("conversaciones").select("id").eq("trabajo_id", id).single())
    const mensajes = async (conv) =>
      (await leer(db.from("mensajes").select("contenido").eq("conversacion_id", conv))).filter((m) =>
        /Ha solicitado cancelar|Ha retirado la solicitud/.test(m.contenido),
      ).length
    assert.equal(await mensajes(t.previo), 0)
    assert.equal(await mensajes(chat.id), 2)
    return null
  }
  // El banco puede completar el cobro antes de que llegue la notificación a la aplicación.
  if (sesion) await cobrar(sesion)
  const rev = (await estado(id)).cancelacion_revision
  assert.ok(rev)
  const mutual = !(n >= 371 && n <= 380)
  await accion(second, "responderCancelacion", [
    id,
    mutual,
    mutual ? "" : "No estoy de acuerdo con los motivos. Pido mediación para poder cerrar el trabajo.",
    [],
    rev,
  ])
  if (!mutual) return mediar(caso, admin)
  assert.equal((await estado(id)).estado, "cancelado")
  if (sesion) await confirmar(await cobrar(sesion))
  return sesion ? "pago_tardio" : n <= 250 ? "cancelacion_pagada" : "cancelacion_sin_pago"
}

async function normal(caso, admin) {
  const {
    c,
    p,
    n,
    trabajo: { id },
  } = caso
  if (n >= 181 && n <= 200) {
    const early = await act(c, "confirmarTrabajoCompletado", [id], "/mis-solicitudes")
    assert.ok(early.error)
    assert.equal((await estado(id)).estado, "en_progreso")
  }
  await accion(
    p,
    "actualizarProgresoTrabajo",
    [id, 50, "Preparación completada. Quedan los acabados y una revisión con el cliente."],
    "/mis-trabajos",
  )
  await entregar(p, id, "Servicio terminado. Se han revisado los acabados y se ha dejado el espacio limpio.")
  await liberar(c, id)
  if (n >= 141 && n <= 160) await liberar(c, id)
  if (n <= 50) {
    await accion(
      c,
      "crearResena",
      [
        {
          trabajo_id: id,
          profesional_id: p.id,
          rating: 4 + (n % 2),
          comentario: "El trabajo se entregó en el plazo acordado y el resultado coincide con el presupuesto.",
        },
      ],
      "/mensajes",
    )
    if (n <= 30) await soporte(caso, admin)
  }
  assert.equal((await estado(id)).estado, "completado")
  return n <= 130
    ? "entrega"
    : n <= 160
      ? "doble_confirmacion"
      : n <= 180
        ? "reapertura_checkout"
        : n <= 200
          ? "liberacion_prematura"
          : n <= 220
            ? "cancelacion_retirada"
            : "caduca_y_reintenta"
}

async function recorrido(caso, admin) {
  const { n } = caso
  if (n > 400) return "hitos_" + (await cerrarHitos(caso, admin))
  await financiar(caso)
  if ((n >= 131 && n <= 140) || (n >= 251 && n <= 260)) return resolverBanco(caso, admin)
  if (n >= 261 && n <= 360) return resolverDisputa(caso, admin)
  if ((n >= 366 && n <= 370) || (n >= 381 && n <= 385)) return plazos(caso, admin)
  if ((n >= 201 && n <= 250) || (n >= 361 && n <= 380) || n >= 391) {
    const escenario = await cancelar(caso, admin)
    if (escenario) return escenario
  }
  return normal(caso, admin)
}

export async function cerrar(caso, admin) {
  caso.escenario = await recorrido(caso, admin)
}
