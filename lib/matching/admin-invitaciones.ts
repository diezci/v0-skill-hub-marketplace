export type EstadoInvitacion = "borrador" | "enviando" | "enviado" | "revision" | "omitido"

export interface PuestoInvitacion {
  id: string
  email: string
  nombre: string
  fuenteUrl: string
  evidencia: string
  asunto: string
  cuerpo: string
  pie: string
  version: string
  estado: EstadoInvitacion
  reintentable: boolean
  reservaHasta: string | null
}

export interface SolicitudInvitaciones {
  id: string
  titulo: string
  categoria: string
  ubicacion: string | null
  avisados: number
  internos: number
  ofertantes: number
  cubiertos: number
  reservados: number
  puestos: PuestoInvitacion[]
}

export interface ContactoManual {
  nombre: string
  email: string
  fuenteUrl: string
  evidencia: string
}

export interface DestinoAdmin {
  solicitudId: string
  destinoId: string
  version: string
}

export interface BorradorAdmin {
  asunto: string
  cuerpo: string
}

export type ResultadoAdmin<T> = { ok: true; data: T } | {
  ok: false
  error: string
  codigo?: "NO_AUTENTICADO" | "SIN_PERMISO" | "ACTUALIZAR"
}

export interface PaginaInvitaciones {
  solicitudes: SolicitudInvitaciones[]
  hayMas: boolean
  usuarioId: string
}

export interface AccionesInvitaciones {
  listar: (pagina: number, usuarioId: string) => Promise<ResultadoAdmin<PaginaInvitaciones>>
  agregar: (solicitudId: string, contacto: ContactoManual, usuarioId: string) => Promise<ResultadoAdmin<null>>
  generar: (destino: DestinoAdmin, usuarioId: string) => Promise<ResultadoAdmin<null>>
  guardar: (destino: DestinoAdmin, borrador: BorradorAdmin, usuarioId: string) => Promise<ResultadoAdmin<null>>
  enviar: (destino: DestinoAdmin, borrador: BorradorAdmin, usuarioId: string) => Promise<ResultadoAdmin<null>>
}
