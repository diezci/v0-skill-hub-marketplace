import "server-only"
import { createAdminClient } from "@/lib/supabase/admin"
import { enviarAvisoPorEmail } from "@/lib/emails/enviar"
import { registrarEventoOperativo } from "@/lib/operaciones"
import { seleccionarProveedores } from "./proveedores"
import { buscarProveedoresExternos, enviarInvitacionExterna } from "./externos"

type Trabajo = {
  id: string
  turno: string
  categoria: string
  ubicacion: string | null
  requisitos: string
  internosListos: boolean
  externosListos: boolean
}
type Envio = {
  id: string
  titulo: string
  mensaje: string
  link: string
  categoria: string
  ubicacion: string | null
} & ({ usuarioId: string; email: null } | { usuarioId: null; email: string; tokenBaja: string })

export async function procesarMatching(solicitudId?: string) {
  const admin = createAdminClient()
  if (!admin) throw new Error("Falta configurar la conexión del proceso de selección.")
  async function rpc<T>(nombre: string, argumentos: Record<string, unknown>) {
    const { data, error } = await admin!.rpc(nombre, argumentos)
    if (error) throw new Error(`No se pudo completar ${nombre} (${error.code}).`)
    return data as T
  }
  const trabajo = await rpc<Trabajo | { omitido: true } | null>("matching_tomar", { p_solicitud: solicitudId ?? null })
  if (!trabajo || "omitido" in trabajo) return { success: true, procesado: Boolean(trabajo), count: 0 }

  const turno = { p_solicitud: trabajo.id, p_turno: trabajo.turno }
  const intentados: string[] = []
  let envioFallido = false
  let fase = "seleccion_interna"
  async function entregarPendientes() {
    while (intentados.length < 3) {
      const destino = await rpc<Envio | null>("matching_siguiente_envio", { ...turno, p_excluir: intentados })
      if (!destino) break
      intentados.push(destino.id)
      try {
        if (destino.email !== null) {
          await enviarInvitacionExterna({
            invitacionId: destino.id, solicitudId: turno.p_solicitud, email: destino.email,
            tokenBaja: destino.tokenBaja, categoria: destino.categoria, ubicacion: destino.ubicacion,
          })
        } else {
          await enviarAvisoPorEmail({
            usuarioId: destino.usuarioId, tipo: "demanda_nueva", titulo: destino.titulo,
            mensaje: destino.mensaje, link: destino.link, idempotencyKey: `matching-interno/${destino.id}`,
          })
        }
        await rpc("matching_confirmar_envio", { ...turno, p_destino: destino.id })
      } catch {
        envioFallido = true
      }
    }
  }

  try {
    const internos = trabajo.internosListos ? [] : await seleccionarProveedores(admin, trabajo.id)
    let count = await rpc<number>("matching_preparar", { ...turno, p_fase: "internos", p_candidatos: internos })
    // Deliver registered providers' notices even if web search is temporarily unavailable.
    await entregarPendientes()
    if (count < 3 && !trabajo.externosListos) {
      fase = "busqueda_externa"
      const externos = await buscarProveedoresExternos({
        categoria: trabajo.categoria, ubicacion: trabajo.ubicacion,
        requisitos: trabajo.requisitos.replace(/https?:\/\/\S+|[\w.%+-]+@[\w.-]+\.[a-z]{2,}|(?:\+?\d[\s().-]*){9,15}/gi, " "),
        // Keep reserves if a candidate has opted out or already has an account.
        limite: (3 - count) * 2,
      })
      count = await rpc<number>("matching_preparar", { ...turno, p_fase: "externos", p_candidatos: externos })
      fase = "envio"
      await entregarPendientes()
    }
    if (envioFallido) { fase = "envio"; throw new Error("Entrega pendiente") }
    await rpc("matching_cerrar", { ...turno, p_error: false })
    return { success: true, procesado: true, count }
  } catch {
    await rpc("matching_cerrar", { ...turno, p_error: true })
    await registrarEventoOperativo({
      area: "sistema", severidad: "aviso", codigo: "matching_pendiente", clave: fase,
      mensaje: "El emparejamiento de una solicitud necesita un reintento.", contexto: { fase, solicitud: trabajo.id },
    })
    return { success: false, procesado: true, error: "El emparejamiento queda pendiente de reintento." }
  }
}
