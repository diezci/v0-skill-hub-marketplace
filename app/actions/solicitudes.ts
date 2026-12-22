"use server"

import { isDeepStrictEqual } from "node:util"
import { construirLinkNotificacion } from "@/lib/notificaciones-contexto"
import { textoServidor } from "@/lib/i18n-servidor"

import { createAdminClient } from "@/lib/supabase/admin"

import { createClient } from "@/lib/supabase/server"
import { revalidatePath } from "next/cache"
import { identidadesEmpresas, validarEmpresaOperacion } from "@/lib/empresas/identidad"
import { after } from "next/server"
import { buscarYEnviarInvitaciones } from "./invitaciones"
import { evaluarContenidoSolicitud, errorContenidoProhibido } from "@/lib/moderacion"
import { CATEGORIAS_SERVICIO_NOMBRES } from "@/lib/categorias"
import { esFechaISOValida, fechaHoyEnEspana } from "@/lib/urgencias"
import { esRangoPresupuestoValido } from "@/lib/precios"
import { seleccionarContratoVigente, seleccionarEscrowContrato } from "@/lib/historial-contratos"
import { validarFechasHitos, validarPresupuestoHitos, type HitoBorrador, type ModalidadPago } from "@/lib/hitos"

function validarPlanDemanda(hitos: unknown, presupuestoMax: number | null | undefined, fechaFinal?: string | null) {
  // La conversión de vuelta admite 1,15 € sin redondear un tercer decimal enviado por un cliente.
  const centimos = typeof presupuestoMax === "number" ? Math.round(presupuestoMax * 100) : NaN
  return validarPresupuestoHitos(hitos, centimos / 100 === presupuestoMax ? centimos : NaN, fechaFinal)
}

function claveCategoria(nombre: string) {
  return nombre
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .trim()
    .toLocaleLowerCase("es-ES")
}

const CATEGORIAS_CANONICAS = new Map(
  CATEGORIAS_SERVICIO_NOMBRES.map((nombre) => [claveCategoria(nombre), nombre] as const),
)

const LIMITES_TEXTO_SOLICITUD = {
  titulo: { minimo: 5, maximo: 120 },
  descripcion: { minimo: 20, maximo: 5000 },
  ubicacion: { minimo: 2, maximo: 100 },
} as const

function categoriaCanonica(valor: unknown) {
  if (typeof valor !== "string") return null
  return CATEGORIAS_CANONICAS.get(claveCategoria(valor)) ?? null
}

function textoSolicitud(
  valor: unknown,
  campo: string,
  minimo: number,
  maximo: number,
): { valor: string; error?: never } | { valor?: never; error: string } {
  if (typeof valor !== "string") return { error: `${campo} no es válido.` }
  const limpio = valor.trim()
  if (limpio.length < minimo) return { error: `${campo} debe tener al menos ${minimo} caracteres.` }
  if (limpio.length > maximo) return { error: `${campo} no puede superar ${maximo} caracteres.` }
  return { valor: limpio }
}

export async function obtenerSolicitudEnviada(envioId: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(envioId)) {
    return { error: await textoServidor("El identificador de envío no es válido. Recarga el formulario.") }
  }
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("Base de datos no disponible") }
  const { data: { user } } = await supabase.auth.getUser()
  if (!user || user.is_anonymous) return { error: await textoServidor("No autenticado") }
  const { data, error } = await supabase.from("solicitudes").select("*").eq("id", envioId).eq("cliente_id", user.id).maybeSingle()
  if (error) return { error: await textoServidor(error.message) }
  return { data, reutilizado: Boolean(data) }
}

export async function crearSolicitud(formData: {
  empresa_id?: string | null
  idempotency_key?: string
  titulo: string
  descripcion: string
  categoria_id: string // This is actually the category name
  ubicacion: string
  presupuesto_min?: number
  presupuesto_max?: number
  urgencia: string
  fecha_necesaria?: string
  archivos_adjuntos?: string[]
  modalidad_pago?: ModalidadPago
  hitos_sugeridos?: HitoBorrador[]
}) {
  const supabase = await createClient()
  if (!supabase) {
    return { error: await textoServidor("El servidor no está configurado correctamente. Falta la conexión con Supabase.") }
  }

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user || user.is_anonymous) {
    return { error: await textoServidor("No autenticado. Por favor inicia sesión para publicar un proyecto.") }
  }

  // A stable submission UUID also serves as the row key. PostgreSQL's primary
  // key resolves concurrent retries atomically without a second invitation.
  const envioId = formData.idempotency_key
  if (envioId !== undefined && (typeof envioId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(envioId))) {
    return { error: await textoServidor("El identificador de envío no es válido. Recarga el formulario.") }
  }
  if (envioId) {
    const { data: existente } = await supabase.from("solicitudes").select("*").eq("id", envioId).eq("cliente_id", user.id).maybeSingle()
    if (existente) return { data: existente, reutilizado: true }
  }

  const errorEmpresa = await validarEmpresaOperacion(supabase, formData.empresa_id)
  if (errorEmpresa) return { error: await textoServidor(errorEmpresa) }

  const modalidadPago = formData.modalidad_pago ?? "unico"
  if (!["unico", "hitos"].includes(modalidadPago)) return { error: "Elige pago único o por hitos." }
  const hitosSugeridos = modalidadPago === "hitos" ? formData.hitos_sugeridos ?? [] : []
  if (modalidadPago === "hitos") {
    const errorHitos = validarPlanDemanda(hitosSugeridos, formData.presupuesto_max, formData.fecha_necesaria)
    if (errorHitos) return { error: await textoServidor(errorHitos) }
  }
  const moderacionHitos = errorContenidoProhibido(...hitosSugeridos.flatMap((hito) => [hito.titulo, hito.descripcion, hito.criterio_aceptacion]))
  if (moderacionHitos) return { error: await textoServidor(moderacionHitos) }

  // No confiamos en la validacion del formulario: esta accion tambien puede
  // invocarse directamente. Limites, taxonomia y moderacion se aplican siempre
  // en el servidor antes de escribir nada en Supabase.
  const titulo = textoSolicitud(
    formData.titulo,
    "El título",
    LIMITES_TEXTO_SOLICITUD.titulo.minimo,
    LIMITES_TEXTO_SOLICITUD.titulo.maximo,
  )
  if (titulo.error) return { error: await textoServidor(titulo.error) }
  const descripcion = textoSolicitud(
    formData.descripcion,
    "La descripción",
    LIMITES_TEXTO_SOLICITUD.descripcion.minimo,
    LIMITES_TEXTO_SOLICITUD.descripcion.maximo,
  )
  if (descripcion.error) return { error: await textoServidor(descripcion.error) }
  const ubicacion = textoSolicitud(
    formData.ubicacion,
    "La ubicación",
    LIMITES_TEXTO_SOLICITUD.ubicacion.minimo,
    LIMITES_TEXTO_SOLICITUD.ubicacion.maximo,
  )
  if (ubicacion.error) return { error: await textoServidor(ubicacion.error) }
  const categoriaNombre = categoriaCanonica(formData.categoria_id)
  if (!categoriaNombre) return { error: await textoServidor("Selecciona una categoría válida.") }
  if (!esRangoPresupuestoValido(formData.presupuesto_min, formData.presupuesto_max)) {
    return { error: await textoServidor("El presupuesto debe usar importes no negativos y el mínimo no puede superar el máximo.") }
  }

  const moderacion = evaluarContenidoSolicitud({
    titulo: titulo.valor,
    descripcion: descripcion.valor,
    categoria: categoriaNombre,
    ubicacion: ubicacion.valor,
  })
  if (!moderacion.permitido) {
    console.warn("[moderacion] Solicitud bloqueada antes de publicarse", {
      usuarioId: user.id,
      codigo: moderacion.codigo,
    })
    return { error: await textoServidor(moderacion.error), codigo: moderacion.codigo }
  }
  if (
    formData.fecha_necesaria &&
    (!esFechaISOValida(formData.fecha_necesaria) || formData.fecha_necesaria < fechaHoyEnEspana())
  ) {
    return { error: await textoServidor("La fecha necesaria debe ser una fecha válida que no esté en el pasado.") }
  }

  let categoria_uuid = null
  if (categoriaNombre) {
    // Case-insensitive lookup so "Reformas integrales" matches "Reformas Integrales", etc.
    const { data: categoria } = await supabase
      .from("categorias")
      .select("id")
      .ilike("nombre", categoriaNombre)
      .maybeSingle()

    if (categoria) {
      categoria_uuid = categoria.id
    } else {
      // Create category if it doesn't exist
      const { data: newCategoria } = await supabase
        .from("categorias")
        .insert({ nombre: categoriaNombre })
        .select("id")
        .single()
      categoria_uuid = newCategoria?.id
    }
  }

  const { data, error } = await supabase
    .from("solicitudes")
    .insert({
      ...(envioId ? { id: envioId } : {}),
      cliente_id: user.id,
      empresa_id: formData.empresa_id || null,
      modalidad_pago: modalidadPago,
      hitos_sugeridos: hitosSugeridos,
      titulo: titulo.valor,
      descripcion: descripcion.valor,
      categoria_id: categoria_uuid,
      ubicacion: ubicacion.valor,
      presupuesto_min: formData.presupuesto_min,
      presupuesto_max: formData.presupuesto_max,
      urgencia: formData.urgencia,
      fecha_necesaria: formData.fecha_necesaria,
      archivos: formData.archivos_adjuntos || [],
      estado: "abierta",
    })
    .select()
    .single()

  if (error) {
    if (envioId && error.code === "23505") {
      const { data: existente } = await supabase.from("solicitudes").select("*").eq("id", envioId).eq("cliente_id", user.id).maybeSingle()
      if (existente) return { data: existente, reutilizado: true }
    }
    console.error("[v0] Error creating solicitud:", error)
    return { error: await textoServidor(error.message) }
  }

  console.log("[v0] Solicitud created successfully:", data)

  // Se ejecuta después de responder, pero queda registrado en el ciclo de vida
  // del servidor para que Vercel no corte la búsqueda ni los correos a mitad.
  after(async () => {
    try {
      const resultado = await buscarYEnviarInvitaciones(data.id)
      if (resultado?.error) console.error("[avisos] No se enviaron las invitaciones:", resultado.error)
    } catch (error) {
      console.error("[avisos] Falló el envío de invitaciones:", error)
    }
  })

  revalidatePath("/")
  revalidatePath("/mis-solicitudes")
  revalidatePath("/demandas")
  return { data }
}

// Helper: fetch categorias by id and return a lookup map
async function obtenerMapaCategorias(supabase: any, categoriaIds: (string | null)[]) {
  const ids = [...new Set(categoriaIds.filter((id): id is string => !!id))]
  if (ids.length === 0) return {} as Record<string, { nombre: string; color: string | null }>

  const { data } = await supabase.from("categorias").select("id, nombre, color").in("id", ids)
  const mapa: Record<string, { nombre: string; color: string | null }> = {}
  for (const cat of data || []) {
    mapa[cat.id] = { nombre: cat.nombre, color: cat.color }
  }
  return mapa
}

// Helper: fetch profiles by id and return a lookup map
async function obtenerMapaPerfiles(supabase: any, clienteIds: (string | null)[]) {
  const ids = [...new Set(clienteIds.filter((id): id is string => !!id))]
  if (ids.length === 0) return {} as Record<string, any>

  const { data } = await supabase
    .from("profiles")
    // Sin teléfono ni email: estas fichas acompañan a listados de demandas que
    // ve cualquiera, y el contacto del cliente no tiene por qué viajar ahí.
    .select("id, nombre, apellido, ubicacion, foto_perfil, bio, fecha_registro, created_at, cuenta_eliminada")
    .in("id", ids)
  const mapa: Record<string, any> = {}
  for (const p of data || []) {
    mapa[p.id] = p
  }
  return mapa
}

export async function obtenerSolicitudes(filtros?: {
  categoria?: string
  estado?: string
}) {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("Base de datos no disponible") }

  let query = supabase.from("solicitudes").select("*").order("created_at", { ascending: false })

  if (filtros?.categoria) {
    query = query.eq("categoria_id", filtros.categoria)
  }

  if (filtros?.estado) {
    query = query.eq("estado", filtros.estado)
  }

  const { data, error } = await query

  if (error) {
    console.error("[v0] Error en obtenerSolicitudes:", error)
    return { error: await textoServidor(error.message) }
  }

  const mapaCategorias = await obtenerMapaCategorias(
    supabase,
    (data || []).map((s: any) => s.categoria_id),
  )
  const mapaPerfiles = await obtenerMapaPerfiles(
    supabase,
    (data || []).map((s: any) => s.cliente_id),
  )

  const empresas = await identidadesEmpresas(supabase, (data || []).map((s: any) => s.empresa_id))
  const enriquecidas = (data || []).map((s: any) => ({
    empresa: empresas[s.empresa_id] || null,
    ...s,
    categoria: s.categoria_id ? mapaCategorias[s.categoria_id] || null : null,
    cliente: s.cliente_id ? mapaPerfiles[s.cliente_id] || null : null,
  }))

  return { data: enriquecidas }
}

export async function actualizarSolicitud(
  id: string,
  campos: {
    categoria_id?: string // Nombre de la categoría; solicitudes guarda su UUID.
    titulo?: string
    descripcion?: string
    ubicacion?: string
    // null = borrar la cifra; undefined = no tocarla. La diferencia importa:
    // ver el comentario del update.
    presupuesto_min?: number | null
    presupuesto_max?: number | null
    hitos_sugeridos?: HitoBorrador[]
    urgencia?: string
    fecha_necesaria?: string | null
  },
) {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("Conexión con la base de datos no disponible.") }

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { codigo: "NO_AUTENTICADO", error: await textoServidor("No autenticado") }

  if (
    campos.fecha_necesaria &&
    (!esFechaISOValida(campos.fecha_necesaria) || campos.fecha_necesaria < fechaHoyEnEspana())
  ) {
    return { error: await textoServidor("La fecha necesaria debe ser una fecha válida que no esté en el pasado.") }
  }

  // Solo se puede editar una demanda propia que siga abierta (sin trabajo en curso).
  const { data: solicitud } = await supabase
    .from("solicitudes")
    .select("cliente_id, estado, titulo, descripcion, ubicacion, categoria_id, presupuesto_min, presupuesto_max, modalidad_pago, hitos_sugeridos, fecha_necesaria")
    .eq("id", id)
    .maybeSingle()

  if (!solicitud || solicitud.cliente_id !== user.id) {
    return { error: await textoServidor("No tienes permiso para editar esta demanda.") }
  }
  if (solicitud.estado !== "abierta") {
    return { error: await textoServidor("Solo puedes editar demandas que sigan abiertas (sin ofertas aceptadas).") }
  }

  const presupuestoMinFinal =
    campos.presupuesto_min === undefined ? solicitud.presupuesto_min : campos.presupuesto_min
  const presupuestoMaxFinal =
    campos.presupuesto_max === undefined ? solicitud.presupuesto_max : campos.presupuesto_max
  if (!esRangoPresupuestoValido(presupuestoMinFinal, presupuestoMaxFinal)) {
    return { error: await textoServidor("El presupuesto debe usar importes no negativos y el mínimo no puede superar el máximo.") }
  }
  const cambianHitos = campos.hitos_sugeridos !== undefined && !isDeepStrictEqual(campos.hitos_sugeridos, solicitud.hitos_sugeridos)
  const fechaFinal = campos.fecha_necesaria === undefined ? solicitud.fecha_necesaria : campos.fecha_necesaria
  if (cambianHitos || (solicitud.modalidad_pago === "hitos" && presupuestoMaxFinal !== solicitud.presupuesto_max)) {
    if (solicitud.modalidad_pago !== "hitos") return { error: await textoServidor("El pago único no tiene hitos") }
    const hitos = campos.hitos_sugeridos === undefined ? solicitud.hitos_sugeridos : campos.hitos_sugeridos
    const errorHitos = validarPlanDemanda(hitos, presupuestoMaxFinal, fechaFinal)
    if (errorHitos) return { error: await textoServidor(errorHitos) }
    if (cambianHitos) {
      const moderacion = errorContenidoProhibido(...hitos.flatMap((h: HitoBorrador) => [h.titulo, h.descripcion, h.criterio_aceptacion]))
      if (moderacion) return { error: await textoServidor(moderacion) }
    }
  } else if (solicitud.modalidad_pago === "hitos" && fechaFinal !== solicitud.fecha_necesaria) {
    const errorFechas = validarFechasHitos(solicitud.hitos_sugeridos, fechaFinal)
    if (errorFechas) return { error: await textoServidor(errorFechas) }
  }

  const titulo = textoSolicitud(
    campos.titulo === undefined ? solicitud.titulo : campos.titulo,
    "El título",
    LIMITES_TEXTO_SOLICITUD.titulo.minimo,
    LIMITES_TEXTO_SOLICITUD.titulo.maximo,
  )
  if (titulo.error) return { error: await textoServidor(titulo.error) }
  const descripcion = textoSolicitud(
    campos.descripcion === undefined ? solicitud.descripcion : campos.descripcion,
    "La descripción",
    LIMITES_TEXTO_SOLICITUD.descripcion.minimo,
    LIMITES_TEXTO_SOLICITUD.descripcion.maximo,
  )
  if (descripcion.error) return { error: await textoServidor(descripcion.error) }
  const ubicacion = textoSolicitud(
    campos.ubicacion === undefined ? solicitud.ubicacion : campos.ubicacion,
    "La ubicación",
    LIMITES_TEXTO_SOLICITUD.ubicacion.minimo,
    LIMITES_TEXTO_SOLICITUD.ubicacion.maximo,
  )
  if (ubicacion.error) return { error: await textoServidor(ubicacion.error) }

  let categoriaNombre: string | undefined
  if (campos.categoria_id !== undefined) {
    const encontrada = categoriaCanonica(campos.categoria_id)
    if (!encontrada) return { error: await textoServidor("Selecciona una categoría válida.") }
    categoriaNombre = encontrada
  }

  let categoriaModeracion = categoriaNombre
  if (categoriaModeracion === undefined && solicitud.categoria_id) {
    const { data: categoriaActual } = await supabase
      .from("categorias")
      .select("nombre")
      .eq("id", solicitud.categoria_id)
      .maybeSingle()
    categoriaModeracion = categoriaActual?.nombre
  }

  // Se valida el estado final completo, no solo los campos recibidos. Esto
  // evita que una llamada parcial reparta una expresion prohibida entre un
  // titulo anterior y una descripcion nueva.
  const moderacion = evaluarContenidoSolicitud({
    titulo: titulo.valor,
    descripcion: descripcion.valor,
    categoria: categoriaModeracion,
    ubicacion: ubicacion.valor,
  })
  if (!moderacion.permitido) {
    console.warn("[moderacion] Edición de solicitud bloqueada", {
      usuarioId: user.id,
      solicitudId: id,
      codigo: moderacion.codigo,
    })
    return { error: await textoServidor(moderacion.error), codigo: moderacion.codigo }
  }

  // Una oferta aceptada crea el trabajo antes de completar la pasarela. En ese
  // intervalo la solicitud aún figura como abierta, pero sus términos ya están
  // vinculados y el trigger de integridad los bloquea. Detectarlo aquí permite
  // responder con un mensaje útil en vez de propagar una excepción de la BD.
  const { data: trabajoVinculado, error: trabajoVinculadoError } = await supabase
    .from("trabajos")
    .select("id, estado")
    .eq("solicitud_id", id)
    .neq("estado", "cancelado")
    .limit(1)
    .maybeSingle()
  if (trabajoVinculadoError) return { error: await textoServidor(trabajoVinculadoError.message) }
  if (trabajoVinculado) {
    return { error: await textoServidor("No puedes editar esta demanda mientras tenga una oferta aceptada o un trabajo activo.") }
  }

  const historico = await demandaConPagoHistorico(supabase, id)
  if (historico.error) return { error: await textoServidor(historico.error) }
  if (historico.pagado) return { error: await textoServidor("Esta demanda conserva un contrato pagado. Publica una copia para cambiar las condiciones sin alterar el historial.") }

  // El selector trabaja con el nombre legible, pero la demanda guarda la FK a
  // `categorias`. Resolverla aquí evita intentar escribir un texto en una
  // columna UUID y mantiene el contrato usado al publicar una demanda.
  let categoriaUuid: string | undefined
  if (categoriaNombre !== undefined) {
    const { data: categoria, error: categoriaError } = await supabase
      .from("categorias")
      .select("id")
      .ilike("nombre", categoriaNombre)
      .maybeSingle()

    if (categoriaError) return { error: await textoServidor(categoriaError.message) }
    if (categoria) {
      categoriaUuid = categoria.id
    } else {
      // Mismo contrato que al publicar: si la taxonomía de la interfaz se ha
      // desplegado antes que su semilla SQL, la primera demanda crea la fila
      // que falta en lugar de impedir el cambio de categoría.
      const { data: nuevaCategoria, error: crearCategoriaError } = await supabase
        .from("categorias")
        .insert({ nombre: categoriaNombre })
        .select("id")
        .single()

      if (crearCategoriaError) {
        // Dos cambios simultáneos pueden intentar crear la misma categoría.
        // La restricción UNIQUE resuelve la carrera; recuperamos la ganadora.
        if (crearCategoriaError.code !== "23505") return { error: await textoServidor(crearCategoriaError.message) }
        const { data: categoriaExistente, error: recuperarCategoriaError } = await supabase
          .from("categorias")
          .select("id")
          .ilike("nombre", categoriaNombre)
          .maybeSingle()
        if (recuperarCategoriaError || !categoriaExistente) {
          return { error: await textoServidor("No se pudo guardar la categoría seleccionada.") }
        }
        categoriaUuid = categoriaExistente.id
      } else if (nuevaCategoria) {
        categoriaUuid = nuevaCategoria.id
      } else {
        return { error: await textoServidor("No se pudo guardar la categoría seleccionada.") }
      }
    }
  }

  // Solo se mandan los campos que vienen. Antes se mandaban todos, y un
  // `undefined` desaparece al serializar el JSON: la columna nunca llegaba a
  // tocarse. Por eso vaciar el presupuesto mínimo no lo borraba —la demanda
  // seguía enseñando el rango viejo— y no había forma de pasar de un rango a
  // una sola cifra. Ahora `null` borra y `undefined` deja como estaba.
  const cambios: Record<string, unknown> = { updated_at: new Date().toISOString() }
  for (const clave of [
    "presupuesto_min",
    "presupuesto_max",
    "urgencia",
    "fecha_necesaria",
  ] as const) {
    if (campos[clave] !== undefined) cambios[clave] = campos[clave]
  }
  if (campos.titulo !== undefined) cambios.titulo = titulo.valor
  if (campos.descripcion !== undefined) cambios.descripcion = descripcion.valor
  if (campos.ubicacion !== undefined) cambios.ubicacion = ubicacion.valor
  if (cambianHitos) cambios.hitos_sugeridos = campos.hitos_sugeridos
  if (categoriaUuid !== undefined) cambios.categoria_id = categoriaUuid

  const { data, error } = await supabase
    .from("solicitudes")
    .update(cambios)
    .eq("id", id)
    .eq("cliente_id", user.id)
    .select()
    .single()

  if (error) return { error: await textoServidor(error.message) }

  // Quien ya ha pujado lo hizo sobre otras condiciones: si cambian el precio,
  // el plazo o el sitio, tiene que poder revisar su oferta.
  await avisarAQuienHaPujado(supabase, {
    solicitudId: id,
    tipo: "demanda_actualizada",
    titulo: "Han cambiado una demanda en la que pujaste",
    mensaje: `El cliente ha modificado "${data?.titulo ?? "una demanda"}". Revisa tu oferta por si ya no encaja con las nuevas condiciones.`,
    link: construirLinkNotificacion({ seccion: "/mis-ofertas", solicitudId: id, aspecto: "demanda_actualizada" }),
  })

  revalidatePath("/mis-solicitudes")
  revalidatePath("/mis-ofertas")
  revalidatePath("/demandas")
  return { data }
}

async function demandaConPagoHistorico(supabase: any, id: string) {
  const { data, error } = await supabase.from("trabajos")
    .select("transacciones_escrow(estado, fecha_retencion)").eq("solicitud_id", id)
  const contratos = data || []
  return {
    error: error?.message,
    conContrato: contratos.length > 0,
    pagado: contratos.some((t: any) =>
      (t.transacciones_escrow || []).some((e: any) => e.fecha_retencion ||
        ["retenido", "fondos_retenidos", "liberado", "completado", "reembolsado", "disputa"].includes(e.estado))),
  }
}

// Conserva los destinatarios antes del DELETE en cascada; enviar el aviso se
// reserva para después de confirmar que la operación realmente se completó.
async function destinatariosConPuja(supabase: any, solicitudId: string) {
  const { data: ofertas, error } = await supabase
    .from("ofertas")
    .select("profesional_id")
    .eq("solicitud_id", solicitudId)
    .in("estado", ["pendiente", "enviada", "en_negociacion"])
  const destinatarios = [...new Set(((ofertas as any[] | null) || []).map((o) => o.profesional_id).filter(Boolean))] as string[]
  return { destinatarios, error }
}

async function avisarAQuienHaPujado(
  supabase: any,
  aviso: { solicitudId: string; tipo: string; titulo: string; mensaje: string; link: string },
  destinatariosPrevios?: string[],
) {
  const destinatarios = destinatariosPrevios ?? (await destinatariosConPuja(supabase, aviso.solicitudId)).destinatarios
  if (destinatarios.length === 0) return

  await createAdminClient()?.from("notificaciones").insert(
    destinatarios.map((id) => ({
      usuario_id: id,
      tipo: aviso.tipo,
      titulo: aviso.titulo,
      mensaje: aviso.mensaje,
      link: aviso.link,
      leida: false,
    })),
  )

  const { enviarAvisoPorEmail } = await import("@/lib/emails/enviar")
  for (const usuarioId of destinatarios) {
    await enviarAvisoPorEmail({ usuarioId, ...aviso })
  }
}

export async function eliminarSolicitud(id: string) {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("Conexión con la base de datos no disponible.") }

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { codigo: "NO_AUTENTICADO", error: await textoServidor("No autenticado") }

  const { data: solicitud } = await supabase
    .from("solicitudes")
    .select("cliente_id, estado, titulo")
    .eq("id", id)
    .maybeSingle()

  if (!solicitud || solicitud.cliente_id !== user.id) {
    return { error: await textoServidor("No tienes permiso para borrar esta demanda.") }
  }
  if (solicitud.estado !== "abierta") {
    return { error: await textoServidor("No puedes borrar una demanda con un trabajo en curso.") }
  }

  const historico = await demandaConPagoHistorico(supabase, id)
  if (historico.error) return { error: await textoServidor(historico.error) }
  if (historico.pagado) return { error: await textoServidor("Esta demanda conserva un contrato pagado. Publica una copia para cambiar las condiciones sin alterar el historial.") }
  // Incluso un contrato cancelado sin pago permite editar, pero impide borrar
  // la demanda original (guardar_integridad_solicitud).
  if (historico.conContrato) return { error: await textoServidor("La demanda forma parte de un historial contractual y debe conservarse") }

  const { destinatarios, error: errorDestinatarios } = await destinatariosConPuja(supabase, id)
  if (errorDestinatarios) return { error: await textoServidor(errorDestinatarios.message) }

  const { data: borradas, error } = await supabase
    .from("solicitudes")
    .delete()
    .eq("id", id)
    .eq("cliente_id", user.id)
    .eq("estado", "abierta")
    .select("id")
  if (error?.code === "23503") {
    return { error: await textoServidor("No se puede borrar la demanda porque tiene registros vinculados que deben conservarse.") }
  }
  if (error) return { error: await textoServidor(error.message) }
  // Una petición concurrente o un cambio de permisos puede dejar cero filas
  // afectadas sin error SQL. Tampoco debe anunciar una retirada que no hizo.
  if (!borradas?.some((fila: { id: string }) => fila.id === id)) {
    return { error: await textoServidor("No tienes permiso para borrar esta demanda.") }
  }

  await avisarAQuienHaPujado(supabase, {
    solicitudId: id,
    tipo: "demanda_retirada",
    titulo: "Han retirado una demanda en la que pujaste",
    mensaje: `El cliente ha borrado "${solicitud.titulo}", así que tu oferta ya no sigue adelante. Puedes seguir pujando en otras demandas.`,
    link: construirLinkNotificacion({ seccion: "/mis-ofertas", solicitudId: id, aspecto: "demanda_retirada" }),
  }, destinatarios)

  revalidatePath("/mis-solicitudes")
  revalidatePath("/mis-ofertas")
  revalidatePath("/demandas")
  return { success: true }
}

export async function obtenerMisSolicitudes() {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("Base de datos no disponible") }

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return { codigo: "NO_AUTENTICADO", error: await textoServidor("No autenticado") }
  }

  const { data, error } = await supabase
    .from("solicitudes")
    .select("*")
    .eq("cliente_id", user.id)
    .order("created_at", { ascending: false })

  if (error) {
    console.error("[v0] Error en obtenerMisSolicitudes:", error)
    return { error: await textoServidor(error.message) }
  }

  const mapaCategorias = await obtenerMapaCategorias(
    supabase,
    (data || []).map((s: any) => s.categoria_id),
  )

  const enriquecidas = await Promise.all(
    (data || []).map(async (s: any) => {
      const { data: ofertas } = await supabase
        .from("ofertas")
        .select(
          "id, precio, tiempo_estimado, unidad_tiempo, descripcion, estado, created_at, profesional_id, archivos, materiales_incluidos, condiciones_pago",
        )
        .eq("solicitud_id", s.id)
      return {
        ...s,
        categoria: s.categoria_id ? mapaCategorias[s.categoria_id] || null : null,
        ofertas: ofertas || [],
      }
    }),
  )

  return { data: enriquecidas }
}

export async function obtenerSolicitudesAbiertas(solicitudId?: string) {
  if (solicitudId !== undefined &&
      (typeof solicitudId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(solicitudId))) {
    return { data: [] }
  }
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("Base de datos no disponible") }

  let consulta = supabase
    .from("solicitudes")
    .select("*")
    .eq("estado", "abierta")
    .order("created_at", { ascending: false })
  if (solicitudId) consulta = consulta.eq("id", solicitudId)
  const { data, error } = await consulta

  if (error) {
    console.error("[v0] Error en obtenerSolicitudesAbiertas:", error)
    return { error: await textoServidor(error.message) }
  }

  const mapaCategorias = await obtenerMapaCategorias(
    supabase,
    (data || []).map((s: any) => s.categoria_id),
  )
  const mapaPerfiles = await obtenerMapaPerfiles(
    supabase,
    (data || []).map((s: any) => s.cliente_id),
  )

  // Cuántas pujas tiene cada demanda. Va por RPC porque la RLS de `ofertas`
  // solo deja ver las propias y las de las demandas de uno: contándolas con un
  // SELECT normal, un profesional veía "0 ofertas" en TODAS las demandas
  // ajenas, tuvieran las que tuvieran. La función solo devuelve el número.
  const { data: conteos } = await supabase.rpc("contar_ofertas_por_solicitud", {
    p_ids: (data || []).map((s: any) => s.id),
  })
  const totalPorSolicitud = new Map<string, number>(
    ((conteos as any[] | null) || []).map((c) => [c.solicitud_id, Number(c.total) || 0]),
  )

  const empresas = await identidadesEmpresas(supabase, (data || []).map((s: any) => s.empresa_id))
  const dataWithCounts = (data || []).map((solicitud: any) => {
    const perfil = solicitud.cliente_id ? mapaPerfiles[solicitud.cliente_id] : null
    return {
      ...solicitud,
      empresa: empresas[solicitud.empresa_id] || null,
      categoria: solicitud.categoria_id ? mapaCategorias[solicitud.categoria_id] || null : null,
      cliente: perfil,
      total_ofertas: totalPorSolicitud.get(solicitud.id) ?? 0,
    }
  })

  return { data: dataWithCounts }
}

export async function obtenerSolicitudesPorUsuario() {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("Base de datos no disponible") }

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return { codigo: "NO_AUTENTICADO", error: await textoServidor("No autenticado") }
  }

  // First get solicitudes
  const { data: solicitudes, error: solicitudesError } = await supabase
    .from("solicitudes")
    .select("*")
    .eq("cliente_id", user.id)
    .order("created_at", { ascending: false })

  if (solicitudesError) {
    console.error("[v0] Error fetching solicitudes:", solicitudesError)
    return { error: await textoServidor(solicitudesError.message) }
  }

  console.log("[v0] Found solicitudes for user:", solicitudes?.length || 0)

  const mapaCategorias = await obtenerMapaCategorias(
    supabase,
    (solicitudes || []).map((s: any) => s.categoria_id),
  )

  const empresasSolicitudes = await identidadesEmpresas(supabase, (solicitudes || []).map((s: any) => s.empresa_id))

  // Then get ofertas for each solicitud with professional info
  const dataWithOfertas = await Promise.all(
    solicitudes.map(async (solicitud: any) => {
      const { data: ofertas, error: ofertasError } = await supabase
        .from("ofertas")
        .select(`
          id,
          precio,
          tiempo_estimado,
          unidad_tiempo,
          descripcion,
          estado,
          created_at,
          profesional_id,
          empresa_id,
          oferta_origen_id,
          actor_usuario_id,
          archivos,
          materiales_incluidos,
          condiciones_pago,
          modalidad_pago, plan_hitos, plan_version, plan_aceptado_cliente, plan_aceptado_proveedor
        `)
        .eq("solicitud_id", solicitud.id)

      if (ofertasError) return null

      const empresasOfertas = await identidadesEmpresas(supabase, (ofertas || []).map((o: any) => o.empresa_id))

      // Get professional profiles for each oferta
      const ofertasWithProfesional = await Promise.all(
        (ofertas || []).map(async (oferta: any) => {
          const { data: profesional, error: profesionalError } = await supabase
            .from("profesionales")
            .select('id, titulo, tarifa_por_hora, rating_promedio, "total_reseñas"')
            .eq("id", oferta.profesional_id)
            .single()

          if (profesionalError) {
            return { ...oferta, profesional: null }
          }

          const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("nombre, apellido, foto_perfil")
            .eq("id", oferta.profesional_id)
            .single()

          if (profileError) {
            return { ...oferta, profesional: profesional }
          }

          return {
            ...oferta,
            empresa: empresasOfertas[oferta.empresa_id] || null,
            profesional: profesional
              ? {
                  ...profesional,
                  profiles: profile,
                }
              : null,
          }
        }),
      )

      // Get the active trabajo for this solicitud (if any) with its escrow,
      // professional info and updates so the "En Progreso" tab can render the
      // confirm/release/reject actions for real data (not only mock data).
      const { data: contratos, error: contratosError } = await supabase
        .from("trabajos")
        .select("*, transacciones_escrow(estado, fecha_retencion)")
        .eq("solicitud_id", solicitud.id)
        .order("created_at", { ascending: false })
      if (contratosError) throw new Error("No se pudo cargar el historial de contratación.")
      const trabajoRow = seleccionarContratoVigente(contratos || [])

      let trabajo: any = null
      if (trabajoRow) {
        const { data: escrows, error: escrowsError } = await supabase
          .from("transacciones_escrow")
          .select("id, estado, monto, fecha_retencion, liquidacion_estado, liquidacion_contexto")
          .eq("trabajo_id", trabajoRow.id)
          .order("created_at", { ascending: false })
        if (escrowsError) throw new Error("No se pudo comprobar el pago del contrato.")
        const escrow = seleccionarEscrowContrato(escrows || [])

        // La oferta aceptada del trabajo: sus adjuntos y condiciones deben
        // seguir visibles para el cliente después de la contratación.
        const { data: ofertaTrabajo } = trabajoRow.oferta_id
          ? await supabase
              .from("ofertas")
              .select("archivos, materiales_incluidos, condiciones_pago, descripcion")
              .eq("id", trabajoRow.oferta_id)
              .maybeSingle()
          : { data: null }

        const { data: profProfile } = await supabase
          .from("profiles")
          .select("nombre, apellido, foto_perfil")
          .eq("id", trabajoRow.profesional_id)
          .maybeSingle()

        const { data: profDatos } = await supabase
          .from("profesionales")
          .select("rating_promedio")
          .eq("id", trabajoRow.profesional_id)
          .maybeSingle()

        const { data: actualizaciones, error: errorActualizaciones } = await supabase
          .from("actualizaciones_trabajo")
          .select("id, tipo, hito_id, mensaje, archivos, progreso, created_at")
          .eq("trabajo_id", trabajoRow.id)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
        if (errorActualizaciones) return null

        // El mensaje y sus archivos pertenecen a la misma entrega, incluso
        // después de resolver una disputa. Cada hito lleva su propia entrega.
        const entrega = actualizaciones?.find(a => a.tipo === "entrega" && !a.hito_id)

        // Defensa adicional durante despliegues escalonados: nunca serializar
        // el antiguo campo privado en la respuesta destinada al cliente.
        const { notas_privadas_proveedor: _notasPrivadas, transacciones_escrow: _resumenPagos, ...trabajoCompartido } = trabajoRow
        trabajo = {
          ...trabajoCompartido,
          mensaje_entrega: entrega?.mensaje ?? null,
          archivos_entrega: entrega?.archivos ?? [],
          escrow: escrow ? { id: escrow.id, estado: escrow.estado, monto: escrow.monto, liquidacion_estado: escrow.liquidacion_estado, confirmacion_en_curso: escrow.liquidacion_contexto?.tipo === "confirmacion" } : null,
          oferta: ofertaTrabajo || null,
          profesional: profProfile
            ? { ...profProfile, rating: profDatos?.rating_promedio ?? null }
            : null,
          // La entrega destacada ya se muestra en su propio bloque.
          actualizaciones: (actualizaciones || []).filter(a => a !== entrega).reverse().map(a => ({
            fecha: a.created_at,
            mensaje: a.mensaje,
            progreso: a.progreso,
          })),
        }
      }

      return {
        ...solicitud,
        empresa: empresasSolicitudes[solicitud.empresa_id] || null,
        categoria: solicitud.categoria_id ? mapaCategorias[solicitud.categoria_id] || null : null,
        ofertas: ofertasWithProfesional,
        historial_pagado: (contratos || []).some((t: any) => (t.transacciones_escrow || []).some((e: any) =>
          e.fecha_retencion || ["retenido", "fondos_retenidos", "liberado", "completado", "reembolsado", "disputa"].includes(e.estado))),
        trabajo,
      }
    }),
  )

  // El sondeo conserva la última lectura completa si falla parte del historial.
  if (dataWithOfertas.includes(null)) return { error: await textoServidor("No se pudo cargar el historial. Inténtalo de nuevo.") }
  return { data: dataWithOfertas }
}
