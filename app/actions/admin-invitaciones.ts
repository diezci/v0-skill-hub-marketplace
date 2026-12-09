"use server"

import type { SupabaseClient } from "@supabase/supabase-js"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { enviarInvitacionExterna, esBuzonProfesional, generarBorradorInvitacion, pieInvitacionExterna, transporteInvitacionesConfigurado, validarBorradorInvitacion } from "@/lib/matching/externos"
import type { BorradorAdmin, ContactoManual, DestinoAdmin, PaginaInvitaciones, PuestoInvitacion, ResultadoAdmin, SolicitudInvitaciones } from "@/lib/matching/admin-invitaciones"

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const POR_PAGINA = 10
type Fallo = Extract<ResultadoAdmin<never>, { ok: false }>
type SolicitudDb = Omit<SolicitudInvitaciones, "puestos"> & {
  descripcion?: string
  puestos: (Omit<PuestoInvitacion, "pie"> & { tokenBaja: string })[]
}
type Reclamo = { estado: string; id: string; solicitudId: string; tokenBaja: string; tokenEnvio: string; email: string; asunto: string; cuerpo: string }

const fallo = (error: string, codigo?: Fallo["codigo"]): Fallo => ({ ok: false, error, codigo })
const desactualizado = () => fallo("La invitación ha cambiado. Actualiza la lista antes de continuar.", "ACTUALIZAR")
const correcto = (): ResultadoAdmin<null> => ({ ok: true, data: null })

async function conAdmin<T>(esperado: string | undefined, ejecutar: (sesion: SupabaseClient, actor: string) => Promise<ResultadoAdmin<T>>): Promise<ResultadoAdmin<T>> {
  try {
    const sesion = await createClient()
    if (!sesion) return fallo("No se pudo conectar con Diime.")
    const { data: { user }, error } = await sesion.auth.getUser()
    if (error || !user || user.is_anonymous || (esperado !== undefined && user.id !== esperado)) return fallo("Inicia sesión con tu cuenta de administración.", "NO_AUTENTICADO")
    const perfil = await sesion.from("profiles").select("es_admin,cuenta_eliminada").eq("id", user.id).maybeSingle()
    if (perfil.error || perfil.data?.es_admin !== true || perfil.data.cuenta_eliminada) return fallo("No tienes permiso para gestionar invitaciones.", "SIN_PERMISO")
    return await ejecutar(sesion, user.id)
  } catch {
    return fallo("No se pudo completar la operación. Vuelve a intentarlo.")
  }
}

function presentar(s: SolicitudDb): SolicitudInvitaciones {
  return {
    id: s.id, titulo: s.titulo, categoria: s.categoria, ubicacion: s.ubicacion, avisados: s.avisados, internos: s.internos,
    ofertantes: s.ofertantes, cubiertos: s.cubiertos, reservados: s.reservados,
    puestos: s.puestos.map(({ tokenBaja, ...puesto }) => {
      let pie = ""
      try { pie = pieInvitacionExterna(s.id, tokenBaja) } catch { /* The draft remains editable while the public email URL is unconfigured. */ }
      return { ...puesto, asunto: puesto.asunto || "", cuerpo: puesto.cuerpo || "", pie }
    }),
  }
}

export async function listarInvitacionesAdmin(pagina = 0, usuarioId?: string): Promise<ResultadoAdmin<PaginaInvitaciones>> {
  return conAdmin(usuarioId, async (sesion, actor) => {
    if (!Number.isSafeInteger(pagina) || pagina < 0 || pagina > 1_000_000) return fallo("Paginación no válida.")
    const { data, error } = await sesion.rpc("admin_matching_solicitudes", { p_limite: POR_PAGINA + 1, p_offset: POR_PAGINA * pagina })
    if (error?.code === "PGRST202" || error?.code === "42883") return fallo("El panel de invitaciones aún no está configurado en la base de datos de este entorno.")
    if (error || !Array.isArray(data)) return fallo("No se pudieron cargar las invitaciones.")
    return { ok: true, data: { solicitudes: data.slice(0, POR_PAGINA).map(presentar), hayMas: data.length > POR_PAGINA, usuarioId: actor } }
  })
}

function destinoValido(destino: DestinoAdmin) {
  return destino && [destino.solicitudId, destino.destinoId, destino.version].every(id => typeof id === "string" && UUID.test(id))
}

export async function agregarContactoAdmin(solicitudId: string, contacto: ContactoManual, usuarioId: string): Promise<ResultadoAdmin<null>> {
  return conAdmin(usuarioId, async sesion => {
    if (!UUID.test(solicitudId) || !contacto || ![contacto.nombre, contacto.email, contacto.fuenteUrl, contacto.evidencia].every(c => typeof c === "string")) {
      return fallo("Revisa los datos del contacto profesional.")
    }
    const nombre = contacto.nombre.trim(), email = contacto.email.trim().toLowerCase(), evidencia = contacto.evidencia.trim()
    let fuente: URL
    try { fuente = new URL(contacto.fuenteUrl.trim()) } catch { return fallo("Indica la página pública donde aparece el correo profesional.") }
    const dominio = email.split("@")[1]
    if (!esBuzonProfesional(email) || fuente.protocol !== "https:" || fuente.username || fuente.password || fuente.port ||
      fuente.hostname.toLowerCase().replace(/^www\./, "") !== dominio || fuente.href.length > 2048 ||
      !nombre || nombre.length > 180 || !evidencia || evidencia.length > 6000) {
      return fallo("Introduce el nombre, un buzón profesional, su página HTTPS del mismo dominio y el servicio que ofrece.")
    }
    const { data, error } = await sesion.rpc("admin_matching_agregar", { p_solicitud: solicitudId, p_nombre: nombre, p_email: email,
      p_fuente_url: fuente.href, p_evidencia: evidencia, p_asunto: "", p_cuerpo: "" })
    if (error?.code === "23505") return fallo("El contacto ya figura en la solicitud o no puede recibir invitaciones.")
    if (error?.code === "55000") return fallo("La solicitud ya no tiene una plaza disponible.", "ACTUALIZAR")
    if (error || !data) return fallo("No se pudo añadir el contacto. Revisa los datos e inténtalo de nuevo.")
    return correcto()
  })
}

export async function generarBorradorAdmin(destino: DestinoAdmin, usuarioId: string): Promise<ResultadoAdmin<null>> {
  return conAdmin(usuarioId, async sesion => {
    if (!destinoValido(destino)) return desactualizado()
    const { data, error } = await sesion.rpc("admin_matching_contexto", { p_solicitud: destino.solicitudId })
    const solicitud: SolicitudDb | null = data
    const puesto = solicitud?.puestos.find(p => p.id === destino.destinoId)
    if (error || !solicitud || !puesto || puesto.estado !== "borrador" || puesto.version !== destino.version) return desactualizado()
    if (puesto.asunto || puesto.cuerpo) return correcto()
    let texto: BorradorAdmin
    try {
      texto = await generarBorradorInvitacion({ categoria: solicitud.categoria, ubicacion: solicitud.ubicacion, nombre: puesto.nombre || puesto.email.split("@")[1],
        evidencia: puesto.evidencia, requisitos: [solicitud.titulo, solicitud.descripcion].filter(Boolean).join(" ") })
    } catch { return fallo("La IA no ha preparado el borrador. Puedes reintentarlo o escribir el correo.") }
    const guardado = await sesion.rpc("admin_matching_guardar", { p_destino: puesto.id, p_version: destino.version, p_asunto: texto.asunto, p_cuerpo: texto.cuerpo })
    if (guardado.error || !guardado.data) return desactualizado()
    return correcto()
  })
}

export async function guardarBorradorAdmin(destino: DestinoAdmin, borrador: BorradorAdmin, usuarioId: string): Promise<ResultadoAdmin<null>> {
  return conAdmin(usuarioId, async sesion => {
    if (!destinoValido(destino)) return desactualizado()
    try { validarBorradorInvitacion(borrador) } catch (error) { return fallo((error as Error).message) }
    const { data, error } = await sesion.rpc("admin_matching_guardar", { p_destino: destino.destinoId, p_version: destino.version, p_asunto: borrador.asunto, p_cuerpo: borrador.cuerpo })
    return error || !data ? desactualizado() : correcto()
  })
}

export async function enviarInvitacionAdmin(destino: DestinoAdmin, borrador: BorradorAdmin, usuarioId: string): Promise<ResultadoAdmin<null>> {
  return conAdmin(usuarioId, async sesion => {
    if (!destinoValido(destino)) return desactualizado()
    try { validarBorradorInvitacion(borrador) } catch (error) { return fallo((error as Error).message) }
    if (!transporteInvitacionesConfigurado()) return fallo("El correo no está configurado en este entorno. El borrador sigue disponible.")
    const admin = createAdminClient()
    if (!admin) return fallo("El servicio de envío no está disponible.")
    const { data, error } = await sesion.rpc("admin_matching_reclamar", { p_destino: destino.destinoId, p_version: destino.version, p_asunto: borrador.asunto, p_cuerpo: borrador.cuerpo })
    const envio: Reclamo | null = data
    if (error || !envio) return desactualizado()
    if (envio.estado === "enviado") return correcto()
    if (envio.estado !== "reclamado" || envio.id !== destino.destinoId || envio.solicitudId !== destino.solicitudId) return desactualizado()
    try {
      const proveedorId = await enviarInvitacionExterna({ invitacionId: envio.id, solicitudId: envio.solicitudId, email: envio.email,
        tokenBaja: envio.tokenBaja, asunto: envio.asunto, cuerpo: envio.cuerpo })
      const resultado = await admin.rpc("matching_confirmar_manual", { p_destino: envio.id, p_token: envio.tokenEnvio, p_proveedor_id: proveedorId })
      if (resultado.error || resultado.data === false) throw new Error("confirmacion")
      return correcto()
    } catch {
      return fallo("El envío está pendiente de confirmación. Actualiza la lista para consultar su estado.", "ACTUALIZAR")
    }
  })
}
