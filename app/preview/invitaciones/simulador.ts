import type {
  AccionesInvitaciones, BorradorAdmin, DestinoAdmin, PuestoInvitacion, ResultadoAdmin, SolicitudInvitaciones,
} from "@/lib/matching/admin-invitaciones"

export type MensajeSimulado = BorradorAdmin & { destinoId: string; email: string; pie: string }
const USUARIO_DEMO = "10000000-0000-4000-8000-000000000001"
const PIE_DEMO = "Invitación de prueba de Diime. Puedes responder si te interesa este servicio."

function redactar(titulo: string, nombre: string): BorradorAdmin {
  return {
    asunto: `Solicitud de presupuesto: ${titulo}`,
    cuerpo: `Hola, ${nombre}:\n\nEn Diime tenemos una solicitud para «${titulo}». ¿Os interesaría preparar un presupuesto?\n\nGracias,\nEl equipo de Diime`,
  }
}

// Each mounted demo owns its fixtures and outbox in memory. Nothing is stored or transmitted.
export function crearSimuladorInvitaciones(alEnviar: (mensaje: MensajeSimulado) => void) {
  const solicitud = { id: "20000000-0000-4000-8000-000000000001", titulo: "Reparar una fuga en la cocina",
    categoria: "Fontanería", ubicacion: "Madrid", avisados: 1, internos: 1, ofertantes: 0, cubiertos: 1, reservados: 1 }
  const puesto: PuestoInvitacion = {
    id: "30000000-0000-4000-8000-000000000001", nombre: "Taller de Prueba", email: "info@fontaneria.example",
    fuenteUrl: "https://fontaneria.example/servicios", evidencia: "El catálogo de prueba incluye reparación de fugas y cobertura en Madrid.",
    ...redactar(solicitud.titulo, "Taller de Prueba"), pie: PIE_DEMO,
    version: "40000000-0000-4000-8000-000000000001", estado: "borrador", reintentable: false, reservaHasta: null,
  }
  const solicitudes: SolicitudInvitaciones[] = [
    { ...solicitud, puestos: [puesto] },
    { id: "20000000-0000-4000-8000-000000000002", titulo: "Pintar las paredes de un salón",
      categoria: "Pintura y decoración", ubicacion: "Valencia", avisados: 0, internos: 0, ofertantes: 0, cubiertos: 0, reservados: 0, puestos: [] },
  ]
  const ok = <T>(data: T): ResultadoAdmin<T> => ({ ok: true, data })
  const error = (mensaje: string): ResultadoAdmin<never> => ({ ok: false, error: mensaje })
  const destino = (clave: DestinoAdmin) => {
    const solicitud = solicitudes.find(s => s.id === clave.solicitudId)
    const puesto = solicitud?.puestos.find(p => p.id === clave.destinoId && p.version === clave.version && p.estado === "borrador")
    return solicitud && puesto ? { solicitud, puesto } : null
  }
  const actualizar = (p: PuestoInvitacion, borrador: BorradorAdmin) => {
    p.asunto = borrador.asunto.trim()
    p.cuerpo = borrador.cuerpo.trim()
    p.version = crypto.randomUUID()
  }
  const acciones: AccionesInvitaciones = {
    async listar(pagina) {
      return ok({ solicitudes: pagina === 0 ? structuredClone(solicitudes) : [], usuarioId: USUARIO_DEMO, hayMas: false })
    },
    async agregar(solicitudId, contacto) {
      const solicitud = solicitudes.find(s => s.id === solicitudId)
      if (!solicitud) return error("Solicitud no encontrada.")
      if (solicitud.cubiertos + solicitud.reservados >= 3) return error("Esta solicitud ya tiene tres proveedores.")
      const email = contacto.email.trim().toLowerCase()
      if (solicitud.puestos.some(p => p.email.split("@")[1] === email.split("@")[1])) return error("Esta empresa ya figura en la solicitud.")
      solicitud.puestos.push({ ...contacto, email, id: crypto.randomUUID(), estado: "borrador", version: crypto.randomUUID(),
        asunto: "", cuerpo: "", pie: PIE_DEMO, reservaHasta: null, reintentable: false })
      solicitud.reservados += 1
      return ok(null)
    },
    async generar(clave) {
      const d = destino(clave)
      if (!d) return error("El borrador ha cambiado. Actualiza la lista.")
      actualizar(d.puesto, redactar(d.solicitud.titulo, d.puesto.nombre))
      return ok(null)
    },
    async guardar(clave, borrador) {
      const d = destino(clave)
      if (!d) return error("El borrador ha cambiado. Actualiza la lista.")
      actualizar(d.puesto, borrador)
      return ok(null)
    },
    async enviar(clave, borrador) {
      const d = destino(clave)
      if (!d) return error("El borrador ha cambiado. Actualiza la lista.")
      actualizar(d.puesto, borrador)
      d.puesto.estado = "enviado"
      d.solicitud.avisados += 1
      d.solicitud.cubiertos += 1
      d.solicitud.reservados -= 1
      alEnviar({ destinoId: d.puesto.id, email: d.puesto.email, asunto: d.puesto.asunto, cuerpo: d.puesto.cuerpo, pie: d.puesto.pie })
      return ok(null)
    },
  }
  return { inicial: structuredClone(solicitudes), usuarioId: USUARIO_DEMO, acciones }
}
