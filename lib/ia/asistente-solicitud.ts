import { z } from "zod"
import { CATEGORIAS_SERVICIO_NOMBRES } from "@/lib/categorias"
import { PRECIO_MAX } from "@/lib/precios"
import { PROVINCIAS_ES } from "@/lib/provincias"
import { esFechaISOValida, fechaHoyEnEspana, OPCION_FECHA_EXACTA, URGENCIAS } from "@/lib/urgencias"

export const MAX_MENSAJE = 1500
export const MAX_HISTORIAL = 8

const texto = (min: number, max: number) => z.string().trim().min(min).max(max)
const importe = z.number().int().min(0).max(PRECIO_MAX)
const urgencias = URGENCIAS.map((u) => u.id as string)
const campos = z.object({
  titulo: texto(5, 120).nullable(),
  descripcion: texto(20, 5000).nullable(),
  categoria: z.string().refine((valor) => CATEGORIAS_SERVICIO_NOMBRES.includes(valor)).nullable(),
  provincia: z.string().refine((valor) => PROVINCIAS_ES.includes(valor)).nullable(),
  urgencia: z.string().refine((valor) => urgencias.includes(valor)).nullable(),
  fecha: z.string().refine(esFechaISOValida).nullable(),
  minimo: importe.nullable(),
  maximo: importe.nullable(),
}).strict().refine((p) => p.minimo === null || (p.maximo !== null && p.minimo <= p.maximo))
  .refine((p) => !p.fecha || !p.urgencia)

export const respuestaAsistente = z.object({
  mensaje: texto(1, MAX_MENSAJE),
  propuesta: campos.refine((p) => !p.fecha || p.fecha >= fechaHoyEnEspana()),
}).strict()

const formulario = z.object({
  title: z.string().max(120), description: z.string().max(5000), category: z.string().max(200),
  location: z.string().max(100), urgency: z.string().max(20), neededDate: z.string().max(10),
  budget: z.tuple([importe, importe]),
}).strict()
export const entradaAsistente = z.object({
  idioma: z.enum(["es", "en"]),
  mensaje: texto(1, MAX_MENSAJE),
  historial: z.array(z.object({ rol: z.enum(["cliente", "asistente"]), texto: texto(1, MAX_MENSAJE) }).strict()).max(MAX_HISTORIAL),
  formulario,
  anterior: campos.nullable(),
}).strict()
export type ConversacionSolicitud = z.infer<typeof entradaAsistente>["historial"]
export type CamposAsistente = z.infer<typeof formulario>
export type PropuestaSolicitud = z.infer<typeof campos>

export function contextoAsistente({ title, description, category, location, urgency, neededDate, budget }: CamposAsistente): CamposAsistente {
  return { title, description, category, location, urgency, neededDate, budget: [...budget] }
}

export function cambiosPropuestos(propuesta: PropuestaSolicitud): Partial<CamposAsistente> {
  const cambios: Partial<CamposAsistente> = {}
  if (propuesta.titulo) cambios.title = propuesta.titulo
  if (propuesta.descripcion) cambios.description = propuesta.descripcion
  if (propuesta.categoria) cambios.category = propuesta.categoria
  if (propuesta.provincia) cambios.location = propuesta.provincia
  if (propuesta.maximo !== null) cambios.budget = [propuesta.minimo ?? 0, propuesta.maximo]
  if (propuesta.fecha) {
    cambios.urgency = OPCION_FECHA_EXACTA
    cambios.neededDate = propuesta.fecha
  } else if (propuesta.urgencia) {
    cambios.urgency = propuesta.urgencia
    cambios.neededDate = ""
  }
  return cambios
}

const nuloO = (opcion: Record<string, unknown>) => ({ anyOf: [opcion, { type: "null" }] })
const propiedades = {
  titulo: nuloO({ type: "string" }), descripcion: nuloO({ type: "string" }),
  categoria: nuloO({ type: "string", enum: CATEGORIAS_SERVICIO_NOMBRES }),
  provincia: nuloO({ type: "string", enum: PROVINCIAS_ES }),
  urgencia: nuloO({ type: "string", enum: urgencias }), fecha: nuloO({ type: "string" }),
  minimo: nuloO({ type: "integer" }), maximo: nuloO({ type: "integer" }),
}

export const esquemaAsistente = {
  type: "object", additionalProperties: false, required: ["mensaje", "propuesta"],
  properties: {
    mensaje: { type: "string" },
    propuesta: { type: "object", additionalProperties: false, required: Object.keys(propiedades), properties: propiedades },
  },
}
