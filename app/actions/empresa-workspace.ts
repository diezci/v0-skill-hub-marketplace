"use server"

import { cargoRepresentacionValido } from "@/lib/empresas/representacion"
import { revalidatePath } from "next/cache"
import { EMPRESA_ESPECIALIZADA_HABILITADA, MENSAJE_ALTA_EMPRESA_PAUSADA } from "@/lib/producto"
import { validarAdjuntosEntrega } from "@/lib/entregas"
import { empresaLocalStore, validarCoberturaEmpresa, validarPreferenciasEmpresa, validarDatosProfesionalesEmpresa } from "@/lib/empresas/local-store"
import { esEmpresasLocal, obtenerActorEmpresaLocal } from "@/lib/empresas/service"
import type { InputActualizarMiembro, InputMiembro, InputPerfilEmpresa } from "@/lib/empresas/local-store"
import { rpcEmpresa, verificacionReal } from "@/lib/empresas/production-store"
import type { ActorEmpresa, ResultadoEmpresa, RolEmpresa, VerificacionEmpresaAdmin } from "@/lib/empresas/types"

function invalidarEmpresa() {
  revalidatePath("/mi-empresa/vista-previa")
  revalidatePath("/mi-empresa")
  revalidatePath("/profesionales")
  revalidatePath("/empresa/[id]", "page")
  revalidatePath("/profesional/[id]", "page")
  revalidatePath("/mi-empresa/invitaciones/[token]", "page")
}

async function ejecutarReal<T>(rpc: string, args: Record<string, unknown> = {}): Promise<ResultadoEmpresa<T>> {
  try {
    const resultado = await rpcEmpresa<T>(rpc, args)
    if (!resultado.error) invalidarEmpresa()
    return resultado
  } catch { return { error: "No se pudo completar la operación. Vuelve a intentarlo." } }
}

async function ejecutar<T>(operacion: (actor: ActorEmpresa) => Promise<ResultadoEmpresa<T>>): Promise<ResultadoEmpresa<T>> {
  try {
    const resultado = await operacion(await obtenerActorEmpresaLocal())
    if (!resultado.error) {
      revalidatePath("/mi-empresa")
      revalidatePath("/profesionales")
      revalidatePath("/empresa/[id]", "page")
      revalidatePath("/profesional/[id]", "page")
      revalidatePath("/mi-empresa/invitaciones/[token]", "page")
    }
    return resultado
  } catch (error) {
    return { error: error instanceof Error ? error.message : "No se pudo completar la operación local." }
  }
}

export async function guardarPerfilEmpresa(input: InputPerfilEmpresa): Promise<ResultadoEmpresa> {
  const cobertura = validarCoberturaEmpresa(input)
  if (cobertura.error) return { error: cobertura.error }
  const preferencias = validarPreferenciasEmpresa(input)
  if (preferencias.error) return { error: preferencias.error }
  const profesionales = validarDatosProfesionalesEmpresa(input)
  if (profesionales.error) return { error: profesionales.error }
  if (!esEmpresasLocal() && profesionales.data) {
    if (!cobertura.data) return { error: "Selecciona al menos una provincia válida de la lista." }
    if (typeof input.ubicacion !== "string" || input.ubicacion.length > 200 || /[\u0000-\u001f\u007f]/.test(input.ubicacion)) return { error: "Revisa la ubicación de la empresa." }
    return ejecutarReal("empresa_editar_perfil_profesional", {
      p_nombre: input.nombre, p_descripcion: input.descripcion, p_ubicacion: input.ubicacion.trim(),
      p_sitio_web: input.web, p_logo: input.logoUrl || null, p_servicios: cobertura.data.servicios, p_provincias: cobertura.data.provincias,
      p_portada: input.portadaUrl || null, p_presupuesto_min_interes: preferencias.data?.presupuestoMinInteres ?? null,
      p_presupuesto_max_interes: preferencias.data?.presupuestoMaxInteres ?? null,
      p_actualizar_portada: input.portadaUrl !== undefined, p_actualizar_presupuesto: preferencias.data !== null,
      p_datos_profesionales: profesionales.data,
    })
  }
  if (!esEmpresasLocal() && (input.portadaUrl !== undefined || preferencias.data)) {
    if (!cobertura.data) return { error: "Selecciona al menos una provincia válida de la lista." }
    return ejecutarReal("empresa_editar_perfil_completo", {
      p_nombre: input.nombre, p_descripcion: input.descripcion, p_ubicacion: cobertura.data.provincias.join(", "),
      p_sitio_web: input.web, p_logo: input.logoUrl || null, p_servicios: cobertura.data.servicios, p_provincias: cobertura.data.provincias,
      p_portada: input.portadaUrl || null, p_presupuesto_min_interes: preferencias.data?.presupuestoMinInteres ?? null,
      p_presupuesto_max_interes: preferencias.data?.presupuestoMaxInteres ?? null,
      p_actualizar_portada: input.portadaUrl !== undefined, p_actualizar_presupuesto: preferencias.data !== null,
    })
  }
  if (!esEmpresasLocal() && cobertura.data) return ejecutarReal("empresa_editar_perfil_cobertura", {
    p_nombre: input.nombre, p_descripcion: input.descripcion, p_ubicacion: cobertura.data.provincias.join(", "),
    p_sitio_web: input.web, p_logo: input.logoUrl || null, p_servicios: cobertura.data.servicios, p_provincias: cobertura.data.provincias,
  })
  if (!esEmpresasLocal()) return ejecutarReal("empresa_editar_perfil", { p_nombre: input.nombre, p_descripcion: input.descripcion, p_ubicacion: input.ubicacion, p_sitio_web: input.web, p_logo: input.logoUrl || null, p_servicios: input.servicios })
  return ejecutar((actor) => empresaLocalStore.guardarPerfil(actor, input))
}
export async function invitarMiembroEmpresa(input: InputMiembro & { cargo?: string; perfilPublico?: boolean }): Promise<ResultadoEmpresa<{ url: string }>> {
  if (!EMPRESA_ESPECIALIZADA_HABILITADA) return { error: MENSAJE_ALTA_EMPRESA_PAUSADA }
  if (!esEmpresasLocal()) {
    const resultado = await ejecutarReal<{ token: string }>("empresa_crear_invitacion", { p_email: input.email, p_cargo: input.cargo || "", p_rol: input.rol, p_permisos: input.permisos, p_perfil_publico: input.perfilPublico === true })
    return resultado.error ? { error: resultado.error } : { data: { url: `/mi-empresa/invitaciones/${encodeURIComponent(resultado.data!.token)}` } }
  }
  return ejecutar((actor) => empresaLocalStore.invitar(actor, input))
}
export async function actualizarMiembroEmpresa(input: Omit<InputActualizarMiembro, "rol"> & { rol: RolEmpresa; cargo?: string; perfilPublico?: boolean }): Promise<ResultadoEmpresa> {
  if (!esEmpresasLocal()) return ejecutarReal("empresa_actualizar_miembro", { p_usuario_id: input.miembroId, p_cargo: input.cargo || "", p_revocar: false, p_rol: input.rol, p_permisos: input.permisos, p_perfil_publico: input.perfilPublico ?? null })
  if (input.rol === "principal") return { error: "El responsable principal no se modifica desde la demostración." }
  const localInput = { ...input, rol: input.rol }
  return ejecutar((actor) => empresaLocalStore.actualizarMiembro(actor, localInput))
}
export async function revocarMiembroEmpresa(miembroId: string): Promise<ResultadoEmpresa> {
  if (!esEmpresasLocal()) return ejecutarReal("empresa_actualizar_miembro", { p_usuario_id: miembroId, p_cargo: null, p_revocar: true })
  return ejecutar((actor) => empresaLocalStore.revocarMiembro(actor, miembroId))
}
export async function cancelarInvitacionEmpresa(id: string): Promise<ResultadoEmpresa> {
  if (!esEmpresasLocal()) return ejecutarReal("empresa_revocar_invitacion", { p_invitacion_id: id })
  return ejecutar((actor) => empresaLocalStore.cancelarInvitacion(actor, id))
}
export async function aceptarInvitacionEmpresa(token: string): Promise<ResultadoEmpresa> {
  if (!EMPRESA_ESPECIALIZADA_HABILITADA) return { error: MENSAJE_ALTA_EMPRESA_PAUSADA }
  if (!esEmpresasLocal()) {
    const result = await ejecutarReal<string>("empresa_aceptar_invitacion", { p_token: token })
    return result.error ? { error: result.error } : { data: undefined }
  }
  return ejecutar((actor) => empresaLocalStore.aceptarInvitacion(actor, token))
}
export async function solicitarVerificacionEmpresa(formData: FormData): Promise<ResultadoEmpresa> {
  if (!cargoRepresentacionValido(formData.get("cargoLegal"))) return { error: "Selecciona un cargo o título de representación válido." }
  if (!esEmpresasLocal()) {
    const documento = formData.get("documento")
    if (!(documento instanceof File) || documento.size < 6 || documento.size > 5 * 1024 * 1024) return { error: "Adjunta un documento PDF de hasta 5 MB." }
    return ejecutarReal("empresa_solicitar_verificacion", {
      p_metodo: String(formData.get("metodo") || "documental"),
      p_representante_nombre: String(formData.get("representanteNombre") || ""),
      p_cargo_legal: String(formData.get("cargoLegal") || ""),
      p_documento_nombre: documento.name,
      p_documento_base64: Buffer.from(await documento.arrayBuffer()).toString("base64"),
      p_consentimiento: formData.get("consentimiento") === "true",
    })
  }
  return ejecutar(async (actor) => {
    const documento = formData.get("documento")
    if (!(documento instanceof File) || documento.size < 6 || documento.size > 5 * 1024 * 1024) return { error: "Adjunta un documento PDF de hasta 5 MB." }
    return empresaLocalStore.solicitarVerificacion(actor, {
      metodo: formData.get("metodo") as "certificado" | "documental",
      representanteNombre: String(formData.get("representanteNombre") ?? ""),
      cargoLegal: String(formData.get("cargoLegal") ?? ""),
      documentoNombre: documento.name,
      documento: new Uint8Array(await documento.arrayBuffer()),
      consentimiento: formData.get("consentimiento") === "true",
    })
  })
}
export async function revisarVerificacionEmpresa(input: { decision: "verificada" | "requiere_informacion"; nota: string; empresaId?: string; verificacionId?: string }): Promise<ResultadoEmpresa> {
  if (!esEmpresasLocal()) {
    if (!input.empresaId) return { error: "Selecciona la empresa que deseas revisar." }
    const resultado = await ejecutarReal<void>("empresa_revisar_verificacion", { p_empresa_id: input.empresaId, p_decision: input.decision, p_nota: input.nota, p_verificacion_id: input.verificacionId || null })
    if (!resultado.error) revalidatePath("/admin/verificaciones-empresas")
    return resultado
  }
  return ejecutar((actor) => empresaLocalStore.revisarVerificacion(actor, input))
}

export async function obtenerVerificacionesEmpresas(): Promise<ResultadoEmpresa<VerificacionEmpresaAdmin[]>> {
  const resultado = await rpcEmpresa<(Parameters<typeof verificacionReal>[0] & { empresa_id: string; empresa_nombre: string; cif: string; identidad_cobros_pendiente?: boolean; cif_cobros_anterior?: string; stripe_account_id?: string })[]>("empresa_verificaciones_listar")
  if (resultado.error) return { error: resultado.error }
  return { data: (resultado.data || []).map((row) => ({ ...verificacionReal(row), empresaId: row.empresa_id, empresaNombre: row.empresa_nombre, nif: row.cif, identidadCobrosPendiente: row.identidad_cobros_pendiente === true, cifCobrosAnterior: row.cif_cobros_anterior, cuentaStripe: row.stripe_account_id })) }
}

// La consola global de Diime aplica siempre la autorización real de plataforma.
export async function retirarVerificacionEmpresa(input: { empresaId: string; verificacionId: string; motivo: string }): Promise<ResultadoEmpresa> {
  if (!input.empresaId || !input.verificacionId) return { error: "Selecciona el expediente que deseas retirar." }
  const resultado = await ejecutarReal<string>("empresa_retirar_verificacion", {
    p_empresa_id: input.empresaId, p_verificacion_id: input.verificacionId, p_motivo: input.motivo,
  })
  if (resultado.error) return { error: resultado.error }
  revalidatePath("/admin/verificaciones-empresas")
  return { data: undefined }
}

export async function descargarVerificacionEmpresa(empresaId: string): Promise<ResultadoEmpresa<{ nombre: string; base64: string }>> {
  if (esEmpresasLocal()) {
    try {
      const actor = await obtenerActorEmpresaLocal()
      const espacio = await empresaLocalStore.espacio(actor)
      if (espacio.error || !espacio.data) return { error: espacio.error || "No hay documentación disponible para esta empresa." }
      if (espacio.data.empresa.id !== empresaId) return { error: "No tienes acceso al documento de representación" }
      const documento = await empresaLocalStore.documentoVerificacion(actor)
      if (documento.error || !documento.data) return { error: documento.error || "No hay documentación disponible para esta empresa." }
      return { data: { nombre: documento.data.nombre, base64: Buffer.from(documento.data.contenido).toString("base64") } }
    } catch (error) {
      return { error: error instanceof Error ? error.message : "No se pudo descargar el documento." }
    }
  }
  const resultado = await rpcEmpresa<{ nombre: string; base64: string } | null>("empresa_verificacion_documento", { p_empresa_id: empresaId })
  if (resultado.error) return { error: resultado.error }
  return resultado.data ? { data: resultado.data } : { error: "No hay documentación disponible para esta empresa." }
}

export async function reasignarTrabajoEmpresa(input: { trabajoId: string; usuarioId: string; parte: "cliente" | "proveedor" }): Promise<ResultadoEmpresa> {
  return ejecutarReal("empresa_reasignar_trabajo", { p_trabajo_id: input.trabajoId, p_usuario_id: input.usuarioId, p_parte: input.parte })
}

export async function actualizarTrabajoEmpresa(input: { trabajoId: string; progreso: number; entregar?: boolean; archivosEntrega?: string[]; mensajeEntrega?: string }): Promise<ResultadoEmpresa> {
  if (!input.entregar) return ejecutarReal("empresa_actualizar_trabajo", { p_trabajo_id: input.trabajoId, p_progreso: input.progreso, p_entregar: false })
  const adjuntos = validarAdjuntosEntrega(input.archivosEntrega ?? [])
  if (adjuntos.error) return { error: adjuntos.error }
  return ejecutarReal("empresa_actualizar_trabajo", {
    p_trabajo_id: input.trabajoId, p_progreso: input.progreso, p_entregar: true,
    p_archivos: adjuntos.archivos, p_mensaje: input.mensajeEntrega || null,
  })
}
export async function solicitarPresupuestoEmpresa(input: { empresaId: string; titulo: string; descripcion: string }): Promise<ResultadoEmpresa<{ id: string }>> {
  return ejecutar((actor) => empresaLocalStore.solicitarPresupuesto(actor, input))
}
