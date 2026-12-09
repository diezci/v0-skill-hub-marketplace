"use client"

import { InvitacionesExternas } from "@/components/admin/invitaciones-externas"
import { agregarContactoAdmin, enviarInvitacionAdmin, generarBorradorAdmin, guardarBorradorAdmin, listarInvitacionesAdmin } from "@/app/actions/admin-invitaciones"
import type { AccionesInvitaciones, SolicitudInvitaciones } from "@/lib/matching/admin-invitaciones"

const acciones: AccionesInvitaciones = {
  listar: listarInvitacionesAdmin, agregar: agregarContactoAdmin, generar: generarBorradorAdmin,
  guardar: guardarBorradorAdmin, enviar: enviarInvitacionAdmin,
}

export function PanelInvitaciones(props: { inicial: SolicitudInvitaciones[]; hayMas: boolean; usuarioId: string }) {
  return <InvitacionesExternas {...props} acciones={acciones} />
}
