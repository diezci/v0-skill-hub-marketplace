"use server"

import { construirLinkNotificacion } from "@/lib/notificaciones-contexto"
import { textoServidor } from "@/lib/i18n-servidor"

import { createClient } from "@/lib/supabase/server"
import { validarActorTrabajoEmpresa } from "@/lib/empresas/identidad"
import { destinatariosOperacionEmpresa } from "@/lib/empresas/notificaciones"
import { revalidatePath } from "next/cache"
import { createAdminClient } from "@/lib/supabase/admin"
import { cerrarCheckoutsPendientes, enviarAvisosExternos, liquidarPagoReclamado } from "@/lib/flujo-pagos"
import { validarAdjuntosEntrega } from "@/lib/entregas"

// Legacy dispute columns are timestamp-without-time-zone written by PostgreSQL
// in UTC. Preserve that instant when serializing beside timestamptz history.
function fechasDisputaUTC<T extends Record<string, unknown>>(disputa: T): T {
  const result: Record<string, unknown> = { ...disputa }
  for (const field of ["created_at", "updated_at", "fecha_resolucion"]) {
    const value = result[field]
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value)) {
      result[field] = value.replace(" ", "T") + "Z"
    }
  }
  return result as T
}

// The caller has already authorized the dispute. Read only the stage's public
// contractual identity, never the other party's financial terms.
async function hitoDeDisputaAutorizada(escrowId?: string | null) {
  if (!escrowId) return null
  const admin = createAdminClient()
  if (!admin) throw new Error("No se pudo consultar el hito de la disputa.")
  const { data, error } = await admin.from("transacciones_escrow")
    .select("hito:trabajos_hitos!escrow_hito_trabajo_fk(id,titulo,importe_centimos)").eq("id", escrowId).maybeSingle()
  if (error) throw error
  return data?.hito || null
}

// Comprueba que el usuario actual es un empleado de Diime (es_admin).
async function requireAdmin(supabase: any) {
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { codigo: "NO_AUTENTICADO", error: await textoServidor("No autenticado" as const) }

  const { data: profile } = await supabase
    .from("profiles")
    .select("es_admin")
    .eq("id", user.id)
    .maybeSingle()

  if (!profile?.es_admin) return { codigo: "SIN_PERMISO", error: await textoServidor("No tienes permiso para acceder al panel de disputas" as const) }
  return { user }
}

export async function crearDisputa(data: {
  trabajo_id: string
  hito_id?: string
  motivo: string
  avisoOtraParte?: { titulo: string; mensaje: string }
}) {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("No se pudo conectar con la base de datos.") }
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { codigo: "NO_AUTENTICADO", error: await textoServidor("No autenticado") }
  const permisoEmpresa = await validarActorTrabajoEmpresa(supabase, data.trabajo_id, user.id)
  if (permisoEmpresa) return { error: await textoServidor(permisoEmpresa) }
  const admin = createAdminClient()
  if (!admin) return { error: await textoServidor("La configuración segura del servidor no está disponible") }
  const motivo = data.motivo?.trim()
  if (!motivo) return { error: await textoServidor("Describe el motivo de la disputa.") }
  try {
    const { data: plan, error: planError } = await admin.from("trabajos").select("modalidad_pago").eq("id", data.trabajo_id).single()
    if (planError) throw planError
    if (plan.modalidad_pago === "hitos" && !data.hito_id) throw new Error("Elige el hito afectado en el plan del trabajo para abrir la disputa.")
    if (!data.hito_id) {
      const { error: bloqueoError } = await admin.rpc("diime_bloquear_checkout", {
        p_trabajo: data.trabajo_id, p_actor: user.id,
      })
      if (bloqueoError) throw bloqueoError
      await cerrarCheckoutsPendientes(admin, data.trabajo_id)
    }
    const { data: disputa, error } = await admin.rpc(data.hito_id ? "diime_abrir_disputa_hito" : "diime_abrir_disputa", {
      p_trabajo: data.trabajo_id, p_actor: user.id, p_motivo: motivo,
      ...(data.hito_id ? { p_hito: data.hito_id } : {}),
    })
    if (error) throw error
    const { data: trabajoAviso } = await admin.from("trabajos").select("titulo, operador_cliente_id, operador_proveedor_id, empresa_cliente_id, empresa_proveedora_id").eq("id", data.trabajo_id).maybeSingle()
    const actorEsCliente = (disputa.parte_actor || disputa.tipo) === "cliente"
    const otraParteId = actorEsCliente ? trabajoAviso?.operador_proveedor_id || disputa.profesional_id : trabajoAviso?.operador_cliente_id || disputa.cliente_id
    const otraParteEmpresa = actorEsCliente ? trabajoAviso?.empresa_proveedora_id : trabajoAviso?.empresa_cliente_id
    const { crearNotificacion } = await import("@/lib/notificaciones")
    const destinatarios = trabajoAviso ? await destinatariosOperacionEmpresa(admin, otraParteEmpresa, otraParteId) : []
    for (const usuarioId of destinatarios) await crearNotificacion({
      usuarioId,
      tipo: "disputa_abierta",
      titulo: data.avisoOtraParte?.titulo || "Se ha abierto una disputa",
      metadata: { titulo_trabajo: trabajoAviso?.titulo, trabajo_id: data.trabajo_id, parte_destinataria: actorEsCliente ? "proveedor" : "cliente" },
      mensaje: data.avisoOtraParte?.mensaje || (disputa.escrow_id
        ? "El trabajo está en disputa. La transferencia queda bloqueada mientras Diime revisa las pruebas."
        : "Se ha abierto una mediación sobre la cancelación. No se ha realizado ningún pago."),
      link: construirLinkNotificacion({ seccion: otraParteEmpresa ? "/mi-empresa" : actorEsCliente ? "/mis-trabajos" : "/mis-solicitudes", trabajoId: data.trabajo_id, aspecto: "disputa" }),
    })
    revalidatePath("/admin/disputas")
    revalidatePath("/mis-trabajos")
    revalidatePath("/mis-solicitudes")
    revalidatePath("/mi-empresa")
    revalidatePath(`/trabajos/${data.trabajo_id}/hitos`)
    return { data: disputa }
  } catch (error: any) {
    return { error: await textoServidor(error.message || "No se pudo abrir la disputa.") }
  }
}

// El cliente rechaza una entrega porque, según él, no cumple lo acordado.
// NO se reembolsa automáticamente: se abre una disputa para que el equipo de
// Diime decida según las pruebas adjuntadas y los términos acordados. El pago
// queda retenido en custodia mientras tanto.
export async function rechazarEntrega(trabajoId: string, motivo: string, archivos: string[] = []) {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("No se pudo conectar con la base de datos.") }
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { codigo: "NO_AUTENTICADO", error: await textoServidor("No autenticado") }

  const razon = motivo?.trim()
  if (!razon) return { error: await textoServidor("Explica por qué la entrega no cumple lo acordado.") }
  const adjuntos = validarAdjuntosEntrega(archivos)
  if (adjuntos.error) return { error: await textoServidor(adjuntos.error) }

  const permiso = await validarActorTrabajoEmpresa(supabase, trabajoId, user.id, "encargos", "cliente")
  if (permiso) return { error: await textoServidor("No tienes permiso para rechazar la entrega de este trabajo.") }
  const admin = createAdminClient()
  if (!admin) return { error: await textoServidor("La configuración segura del servidor no está disponible") }
  // La RPC vuelve a validar al cliente y el estado entregado bajo el mismo
  // bloqueo que las confirmaciones. Disputa, custodia e historial con evidencias
  // se guardan juntos; un adjunto inválido no deja un rechazo incompleto.
  const { data: disputa, error } = await admin.rpc("diime_rechazar_entrega", {
    p_trabajo: trabajoId, p_actor: user.id, p_motivo: razon, p_adjuntos: adjuntos.archivos,
  })
  if (error) return { error: await textoServidor(error.message) }

  // Los avisos externos no cambian el resultado de una operación ya guardada.
  try {
    const { data: trabajo } = await admin.from("trabajos")
      .select("titulo, profesional_id, operador_proveedor_id, empresa_proveedora_id").eq("id", trabajoId).maybeSingle()
    if (trabajo) {
      const { crearNotificacion } = await import("@/lib/notificaciones")
      const destinatarios = await destinatariosOperacionEmpresa(admin, trabajo.empresa_proveedora_id, trabajo.operador_proveedor_id || trabajo.profesional_id)
      for (const usuarioId of destinatarios) await crearNotificacion({
        usuarioId, tipo: "disputa_abierta", titulo: "El cliente ha rechazado tu entrega",
        metadata: { titulo_trabajo: trabajo.titulo, trabajo_id: trabajoId, parte_destinataria: "proveedor" },
        mensaje: `El cliente considera que "${trabajo.titulo ?? "el trabajo"}" no cumple lo acordado. La transferencia sigue bloqueada y el equipo de Diime decidirá según las pruebas y los términos. Motivo: ${razon}`,
        link: construirLinkNotificacion({ seccion: trabajo.empresa_proveedora_id ? "/mi-empresa" : "/mis-trabajos", trabajoId, aspecto: "disputa" }),
      })
    }
  } catch (avisoError) {
    console.error("No se pudo enviar el aviso de rechazo de entrega", avisoError)
  }

  revalidatePath("/admin/disputas")
  revalidatePath("/mis-trabajos")
  revalidatePath("/mis-solicitudes")
  revalidatePath("/mi-empresa")
  return { data: disputa }
}

// Disputas del usuario actual (donde es cliente o profesional), para que siga
// las que ha abierto él y las que la otra parte ha abierto contra él.
export async function obtenerMisDisputas() {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("No se pudo conectar con la base de datos.") }
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { codigo: "NO_AUTENTICADO", error: await textoServidor("No autenticado"), data: [] }

  const { data, error } = await supabase
    .from("disputas")
    .select("id, trabajo_id, escrow_id, estado_trabajo_previo, cliente_id, profesional_id, tipo, motivo, estado, origen, stripe_disputa_id, stripe_disputa_estado, stripe_disputa_plazo, stripe_transfer_reversal_id, resolucion, resultado, fecha_resolucion, created_at")
    .or(`cliente_id.eq.${user.id},profesional_id.eq.${user.id}`)
    .order("created_at", { ascending: false })

  if (error) {
    if (error.code === "42P01") return { data: [] }
    return { error: await textoServidor(error.message), data: [] }
  }

  // Enriquecer con el título del trabajo y el nombre de la otra parte.
  const otrosIds = [
    ...new Set(
      (data || [])
        .map((d: any) => (d.cliente_id === user.id ? d.profesional_id : d.cliente_id))
        .filter((x): x is string => !!x),
    ),
  ]
  const perfiles: Record<string, any> = {}
  if (otrosIds.length > 0) {
    const { data: profs } = await supabase.from("profiles").select("id, nombre, apellido").in("id", otrosIds)
    for (const p of profs || []) perfiles[p.id] = p
  }

  const enriquecidas = await Promise.all(
    (data || []).map(async (d: any) => {
      const { data: trabajo } = await supabase
        .from("trabajos")
        .select(
          "titulo, estado, cancelacion_solicitada_por, cancelacion_adjuntos_solicitante, cancelacion_respuesta_razon, cancelacion_adjuntos_respuesta",
        )
        .eq("id", d.trabajo_id)
        .maybeSingle()
      const otraParteId = d.cliente_id === user.id ? d.profesional_id : d.cliente_id
      // tipo = quién la abrió ("cliente" o "proveedor"). La abrió el usuario
      // actual si su rol en el trabajo coincide con el tipo de la disputa.
      const miRol = d.cliente_id === user.id ? "cliente" : "proveedor"
      return {
        ...fechasDisputaUTC(d),
        hito: await hitoDeDisputaAutorizada(d.escrow_id),
        trabajo_titulo: trabajo?.titulo ?? "Trabajo",
        trabajo_estado: trabajo?.estado ?? null,
        cancelacion_solicitada_por: trabajo?.cancelacion_solicitada_por ?? null,
        cancelacion_respuesta_razon: trabajo?.cancelacion_respuesta_razon ?? null,
        cancelacion_adjuntos_solicitante: trabajo?.cancelacion_adjuntos_solicitante ?? [],
        cancelacion_adjuntos_respuesta: trabajo?.cancelacion_adjuntos_respuesta ?? [],
        la_abri_yo: d.origen === "usuario" && !d.stripe_disputa_id && d.tipo === miRol,
        // Mi papel EN ESTA disputa. Es imprescindible: el mismo fallo se lee al
        // revés según seas cliente o profesional, y hasta ahora la pantalla lo
        // deducía de en qué sección estabas, no de la disputa.
        soy_cliente: d.cliente_id === user.id,
        otra_parte: perfiles[otraParteId] || null,
      }
    }),
  )

  return { data: enriquecidas }
}

// Retirar una disputa de la parte contractual que representa el usuario actual.
// La validación del operador vigente y la restauración del trabajo/escrow las hace la
// RPC restringida diime_retirar_disputa; aquí solo avisamos a la otra parte
// y a los admins de que ya no hay nada que revisar.
export async function retirarDisputa(disputaId: string) {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("No se pudo conectar") }
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { codigo: "NO_AUTENTICADO", error: await textoServidor("No autenticado") }

  const admin = createAdminClient()
  if (!admin) return { error: await textoServidor("La configuración segura del servidor no está disponible") }
  // El identificador permite comprobar el acceso sin leer las partes ni el contenido.
  const sinPermiso = "No tienes permiso sobre este trabajo"
  const { data: referencia } = await admin.from("disputas")
    .select("trabajo_id").eq("id", disputaId).maybeSingle()
  if (!referencia) return { error: await textoServidor(sinPermiso) }
  const permisoEmpresa = await validarActorTrabajoEmpresa(supabase, referencia.trabajo_id, user.id)
  if (permisoEmpresa) return { error: await textoServidor(sinPermiso) }
  const { data: disputa } = await admin.from("disputas")
    .select("trabajo_id, cliente_id, profesional_id, tipo").eq("id", disputaId).maybeSingle()
  if (!disputa || disputa.trabajo_id !== referencia.trabajo_id || !["cliente", "proveedor"].includes(disputa.tipo)) {
    return { error: await textoServidor(sinPermiso) }
  }
  const permisoParte = await validarActorTrabajoEmpresa(supabase, disputa.trabajo_id, user.id, "encargos", disputa.tipo)
  if (permisoParte) return { error: await textoServidor("Solo la parte que abrió la disputa puede retirarla.") }
  const { data: resultado, error } = await admin.rpc("diime_retirar_disputa", { p_disputa: disputaId, p_actor: user.id })
  if (error) return { error: await textoServidor(error.message) }
  if (resultado !== "ok") {
    const motivos: Record<string, string> = {
      no_encontrada: "La disputa no existe.",
      no_abierta: "Esta disputa ya no está abierta: no se puede retirar.",
      no_autorizado: "Solo la parte que abrió la disputa puede retirarla.",
      contracargo: "Un contracargo bancario debe gestionarse en Stripe y no puede retirarse aquí.",
      liquidacion_iniciada: "Diime ya ha iniciado la resolución económica. No se puede retirar la disputa.",
      requiere_conciliacion: "Este expediente necesita conciliar su pago antes de poder retirarse.",
    }
    return { error: await textoServidor(motivos[resultado as string] || "No se ha podido retirar la disputa.") }
  }

  if (disputa) {
    const { data: trabajo } = await admin.from("trabajos")
      .select("titulo, operador_cliente_id, operador_proveedor_id, empresa_cliente_id, empresa_proveedora_id")
      .eq("id", disputa.trabajo_id).maybeSingle()
    const titulo = trabajo?.titulo ?? "un trabajo"
    // La RPC ha autorizado la retirada por este lado; no volver a inferirlo del autor histórico.
    const actorEsCliente = disputa.tipo === "cliente"
    const otraParteId = actorEsCliente ? trabajo?.operador_proveedor_id || disputa.profesional_id : trabajo?.operador_cliente_id || disputa.cliente_id
    const otraParteEmpresa = actorEsCliente ? trabajo?.empresa_proveedora_id : trabajo?.empresa_cliente_id
    const { crearNotificacion } = await import("@/lib/notificaciones")
    const destinatarios = trabajo ? await destinatariosOperacionEmpresa(admin, otraParteEmpresa, otraParteId) : []
    for (const usuarioId of destinatarios) {
      await crearNotificacion({
        usuarioId,
        tipo: "disputa_retirada",
        titulo: "Disputa retirada",
        metadata: { titulo_trabajo: titulo, trabajo_id: disputa.trabajo_id, parte_destinataria: actorEsCliente ? "proveedor" : "cliente" },
        mensaje: `Se ha retirado la disputa sobre "${titulo}". El trabajo continúa con normalidad.`,
        link: construirLinkNotificacion({ seccion: otraParteEmpresa ? "/mi-empresa" : actorEsCliente ? "/mis-trabajos" : "/mis-solicitudes", trabajoId: disputa.trabajo_id, aspecto: "disputa" }),
      })
    }
    const { data: admins } = await admin.from("profiles").select("id").eq("es_admin", true)
    if (admins?.length) {
      await admin.from("notificaciones").insert(
        admins.map((a: { id: string }) => ({
          usuario_id: a.id,
          tipo: "disputa_retirada_admin",
          titulo: "Disputa retirada",
          metadata: { titulo_trabajo: titulo, trabajo_id: disputa.trabajo_id, disputa_id: disputaId },
          mensaje: `Se ha retirado la disputa sobre "${titulo}"; ya no requiere revisión.`,
          link: construirLinkNotificacion({ seccion: "/admin/disputas", trabajoId: disputa.trabajo_id, aspecto: "disputa_retirada" }),
          leida: false,
        })),
      )
    }
  }

  revalidatePath("/admin/disputas")
  revalidatePath("/mis-trabajos")
  revalidatePath("/mis-solicitudes")
  revalidatePath("/mi-empresa")
  return { success: true }
}

// Lista de disputas para el panel admin (con datos básicos del trabajo y partes).
export async function obtenerDisputas() {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("No se pudo conectar con la base de datos.") }
  const auth = await requireAdmin(supabase)
  if ("error" in auth) return { codigo: auth.codigo, error: await textoServidor(auth.error) }

  const { data: disputas, error } = await supabase
    .from("disputas")
    .select("*")
    .order("created_at", { ascending: false })

  if (error) return { error: await textoServidor(error.message) }

  const idsResponsables = [...new Set((disputas || []).map((d: any) => d.responsable_id).filter(Boolean))]
  const responsables = idsResponsables.length
    ? await supabase.from("profiles").select("id, nombre, apellido, es_admin").in("id", idsResponsables)
    : { data: [], error: null }
  if (responsables.error) return { error: await textoServidor(responsables.error.message) }

  // Enriquecer con trabajo y nombres de las partes.
  const enriquecidas = await Promise.all(
    (disputas || []).map(async (d: any) => {
      const { data: trabajo } = await supabase
        .from("trabajos")
        .select("id, titulo, precio_acordado, estado")
        .eq("id", d.trabajo_id)
        .maybeSingle()
      const { data: cliente } = await supabase
        .from("profiles")
        .select("nombre, apellido, foto_perfil")
        .eq("id", d.cliente_id)
        .maybeSingle()
      const { data: profesional } = await supabase
        .from("profiles")
        .select("nombre, apellido, foto_perfil")
        .eq("id", d.profesional_id)
        .maybeSingle()
      return { ...fechasDisputaUTC(d), hito: await hitoDeDisputaAutorizada(d.escrow_id), trabajo, cliente, profesional, responsable: responsables.data?.find((p: any) => p.id === d.responsable_id) || null }
    }),
  )

  return { data: enriquecidas }
}

export async function asignarmeDisputa(disputaId: string, asignar = true) {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("No se pudo conectar con la base de datos.") }
  const auth = await requireAdmin(supabase)
  if ("error" in auth) return { codigo: auth.codigo, error: await textoServidor(auth.error) }
  const { error } = await supabase.rpc("diime_asignarme_disputa", { p_disputa: disputaId, p_asignar: asignar })
  if (error) return { error: await textoServidor(error.message) }
  revalidatePath("/admin/disputas")
  revalidatePath("/admin/operaciones")
  return { success: true }
}

// Detalle completo de una disputa para que el empleado pueda resolverla:
// conversación, pruebas/archivos, historial del trabajo y estado del escrow.
export async function obtenerDetalleDisputa(disputaId: string) {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("No se pudo conectar con la base de datos.") }
  const auth = await requireAdmin(supabase)
  if ("error" in auth) return { codigo: auth.codigo, error: await textoServidor(auth.error) }

  const { data: disputa, error } = await supabase
    .from("disputas")
    .select("*")
    .eq("id", disputaId)
    .maybeSingle()
  if (error) return { error: await textoServidor(error.message) }
  if (!disputa) return { error: await textoServidor("Disputa no encontrada") }

  const { data: responsable, error: responsableError } = disputa.responsable_id
    ? await supabase.from("profiles").select("id, nombre, apellido, es_admin").eq("id", disputa.responsable_id).maybeSingle()
    : { data: null, error: null }
  if (responsableError) return { error: await textoServidor(responsableError.message) }

  const { data: trabajo } = await supabase
    .from("trabajos")
    .select("*")
    .eq("id", disputa.trabajo_id)
    .maybeSingle()

  const { data: clienteBase } = await supabase
    .from("profiles")
    .select("id, nombre, apellido, foto_perfil, ubicacion")
    .eq("id", disputa.cliente_id)
    .maybeSingle()

  const { data: profesionalBase } = await supabase
    .from("profiles")
    .select("id, nombre, apellido, foto_perfil, ubicacion")
    .eq("id", disputa.profesional_id)
    .maybeSingle()

  // Contacto de ambas partes: para resolver una disputa hace falta, pero ya no
  // se lee de `profiles` (ver scripts/043). La RPC solo responde a las partes
  // del trabajo y a un admin, que son quienes abren esta vista.
  const { data: contactos } = await supabase.rpc("contacto_perfiles", {
    p_ids: [disputa.cliente_id, disputa.profesional_id],
  })
  const conContacto = (base: any) => {
    if (!base) return base
    const c = (contactos as any[] | null)?.find((x) => x.id === base.id)
    return { ...base, email: c?.email ?? null, telefono: c?.telefono ?? null }
  }
  const cliente = conContacto(clienteBase)
  const profesional = conContacto(profesionalBase)

  const { data: escrow } = disputa.escrow_id
    ? await supabase.from("transacciones_escrow").select("*").eq("id", disputa.escrow_id).maybeSingle()
    : { data: null }

  const { data: solicitud } = trabajo?.solicitud_id
    ? await supabase
        .from("solicitudes")
        .select("titulo, descripcion, archivos, ubicacion, presupuesto_min, presupuesto_max")
        .eq("id", trabajo.solicitud_id)
        .maybeSingle()
    : { data: null }

  const { data: oferta } = trabajo?.oferta_id
    ? await supabase
        .from("ofertas")
        .select("precio, descripcion, tiempo_estimado, unidad_tiempo, archivos")
        .eq("id", trabajo.oferta_id)
        .maybeSingle()
    : { data: null }

  // Platform administration is authorized above. Corporate conversations have
  // their own membership RLS, so read only the threads explicitly tied to this
  // disputed job through the internal client. Personal correspondence with no
  // link to this job is never included.
  const admin = createAdminClient()
  if (!admin) return { error: await textoServidor("La configuración segura del servidor no está disponible.") }
  const [personales, empresariales, facturacion] = await Promise.all([
    admin.from("conversaciones").select("id").eq("trabajo_id", disputa.trabajo_id),
    admin.from("empresa_conversaciones").select("id").eq("trabajo_id", disputa.trabajo_id),
    supabase.rpc("facturacion_trabajo", { p_trabajo_id: disputa.trabajo_id }),
  ])
  const errorContexto = personales.error || empresariales.error || facturacion.error
  if (errorContexto) return { error: await textoServidor(errorContexto.message) }
  const mensajes: any[] = []
  for (const grupo of [
    { tabla: "mensajes", origen: "personal", ids: (personales.data || []).map((c: any) => c.id), campos: "id,remitente_id,contenido,tipo,archivo_url,archivo_nombre,created_at" },
    { tabla: "empresa_mensajes", origen: "empresa", ids: (empresariales.data || []).map((c: any) => c.id), campos: "id,remitente_id,remitente_nombre,empresa_id,contenido,tipo,archivo_url,archivo_nombre,created_at" },
  ]) {
    if (!grupo.ids.length) continue
    for (let desde = 0; ; desde += 500) {
      const pagina = await admin.from(grupo.tabla).select(grupo.campos)
        .in("conversacion_id", grupo.ids).order("created_at").order("id").range(desde, desde + 499)
      if (pagina.error) return { error: await textoServidor(pagina.error.message) }
      const filas = (pagina.data || []) as any[]
      mensajes.push(...filas.map((m) => ({ ...m, origen_chat: grupo.origen })))
      if (filas.length < 500) break
    }
  }
  mensajes.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)))

  // Historial del trabajo + pruebas adjuntas.
  const actualizaciones: any[] = []
  for (let desde = 0; ; desde += 500) {
    const pagina = await supabase.from("actualizaciones_trabajo")
      .select("id, usuario_id, tipo, mensaje, progreso, archivos, created_at")
      .eq("trabajo_id", disputa.trabajo_id)
      .order("created_at", { ascending: true }).order("id", { ascending: true })
      .range(desde, desde + 499)
    if (pagina.error) return { error: await textoServidor(pagina.error.message) }
    const filas = (pagina.data || []) as any[]
    actualizaciones.push(...filas)
    if (filas.length < 500) break
  }

  return {
    data: {
      disputa: fechasDisputaUTC(disputa),
      hito: await hitoDeDisputaAutorizada(disputa.escrow_id),
      stripe_dashboard_url: disputa.stripe_disputa_id ? `https://dashboard.stripe.com/${
        process.env.DIIME_QA_PROFILE === "sandbox" && /^acct_[A-Za-z0-9]+$/.test(process.env.DIIME_QA_STRIPE_ACCOUNT_ID || "")
          ? `${process.env.DIIME_QA_STRIPE_ACCOUNT_ID}/` : ""
      }${escrow?.stripe_session_id?.startsWith("cs_test_") ? "test/" : ""}disputes/${encodeURIComponent(disputa.stripe_disputa_id)}` : null,
      responsable,
      actor_id: auth.user.id,
      trabajo,
      cliente,
      profesional,
      escrow,
      solicitud,
      oferta,
      mensajes,
      facturacion: facturacion.data || [],
      actualizaciones: actualizaciones || [],
    },
  }
}

/**
 * Resuelve una disputa. El empleado decide a favor de quién y, si procede,
 * se ejecuta el reembolso real en Stripe.
 *  - "cliente": reembolso al cliente (total o parcial) y se cierra el trabajo.
 *  - "proveedor": se liberan los fondos al proveedor.
 *  - "parcial": reembolso parcial al cliente; el resto queda para el proveedor.
 */
export async function resolverDisputa(data: {
  disputa_id: string
  resolucion: "cliente" | "proveedor" | "parcial"
  nota: string
  monto_reembolso?: number
}) {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("No se pudo conectar con la base de datos.") }
  const auth = await requireAdmin(supabase)
  if ("error" in auth) return { codigo: auth.codigo, error: await textoServidor(auth.error) }
  const admin = createAdminClient()
  if (!admin) return { error: await textoServidor("La configuración segura del servidor no está disponible") }
  if (!data.nota?.trim()) return { error: await textoServidor("Escribe la justificación de la resolución.") }
  const { data: disputa, error: readError } = await admin.from("disputas").select("*")
    .eq("id", data.disputa_id).maybeSingle()
  if (readError || !disputa) return { error: await textoServidor("Disputa no encontrada") }
  if (disputa.origen !== "usuario" || disputa.stripe_disputa_id) {
    return { error: await textoServidor("Este expediente contiene un contracargo bancario. Debe conciliarse primero en Stripe.") }
  }
  if (disputa.estado === "retirada") return { error: await textoServidor("La disputa fue retirada.") }
  if (!["abierta", "en_revision", "resuelta"].includes(disputa.estado)) return { error: await textoServidor("La disputa no admite esta resolución.") }
  try {
    if (!disputa.escrow_id) {
      await cerrarCheckoutsPendientes(admin, disputa.trabajo_id)
      const { data: mediacion, error } = await admin.rpc("diime_resolver_mediacion", {
        p_disputa: disputa.id, p_actor: auth.user.id, p_resolucion: data.resolucion, p_nota: data.nota,
      })
      if (error) throw error
      await enviarAvisosExternos(mediacion.avisos, admin)
    } else {
      const { data: escrow, error } = await admin.from("transacciones_escrow").select("*")
        .eq("id", disputa.escrow_id).single()
      if (error) throw error
      const base = Number(escrow.monto_base)
      const montoReembolso = data.resolucion === "cliente" ? base
        : data.resolucion === "proveedor" ? 0 : Number(data.monto_reembolso)
      if (!Number.isFinite(montoReembolso)) return { error: await textoServidor("Introduce un reembolso válido.") }
      const { data: reclamada, error: claimError } = await admin.rpc("diime_reclamar_liquidacion", {
        p_escrow: escrow.id, p_actor: auth.user.id, p_tipo: "disputa", p_reembolso: montoReembolso,
        p_disputa: disputa.id, p_resolucion: data.resolucion, p_nota: data.nota,
      })
      if (claimError) throw claimError
      await liquidarPagoReclamado(admin, reclamada)
    }
    revalidatePath("/admin/disputas")
    revalidatePath("/mis-trabajos")
    revalidatePath("/mis-solicitudes")
    return { data: { ok: true } }
  } catch (error: any) {
    return { error: await textoServidor(error.message || "No se pudo resolver la disputa. El reparto iniciado se conserva para reintentarlo.") }
  }
}
