"use server"

import { textoServidor } from "@/lib/i18n-servidor"
import { createClient } from "@/lib/supabase/server"
import { procesarMatching } from "@/lib/matching/procesar"

export async function buscarYEnviarInvitaciones(solicitudId: string) {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("Base de datos no disponible") }
  const { data: { user } } = await supabase.auth.getUser()
  if (!user || user.is_anonymous) return { codigo: "NO_AUTENTICADO", error: await textoServidor("No autenticado") }

  const { data: solicitud, error } = await supabase.from("solicitudes")
    .select("cliente_id, estado").eq("id", solicitudId).maybeSingle()
  if (error || !solicitud) return { error: await textoServidor("Solicitud no encontrada") }
  if (solicitud.cliente_id !== user.id || solicitud.estado !== "abierta") {
    return { error: await textoServidor("Solo el cliente puede avisar de su demanda abierta") }
  }
  return procesarMatching(solicitudId)
}

// Get invitations for a professional
export async function getInvitacionesProfesional(profesionalId: string) {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("Base de datos no disponible") }

  const { data, error } = await supabase
    .from("invitaciones")
    .select("*, solicitudes(id, titulo, descripcion, presupuesto_min, presupuesto_max, ubicacion, urgencia, categorias(nombre))")
    .eq("profesional_id", profesionalId)
    .eq("estado", "pendiente")
    .order("created_at", { ascending: false })

  if (error) {
    return { error: await textoServidor(error.message) }
  }

  return { data }
}

// Accept or reject an invitation
export async function responderInvitacion(
  invitacionId: string, 
  respuesta: "aceptada" | "rechazada"
) {
  const supabase = await createClient()
  if (!supabase) return { error: await textoServidor("Base de datos no disponible") }

  const { error } = await supabase
    .from("invitaciones")
    .update({ 
      estado: respuesta,
      updated_at: new Date().toISOString()
    })
    .eq("id", invitacionId)

  if (error) {
    return { error: await textoServidor(error.message) }
  }

  return { success: true }
}
