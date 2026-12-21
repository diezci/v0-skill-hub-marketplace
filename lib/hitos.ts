/** Payment plans use integer cents from draft to settlement. */
export type ModalidadPago = "unico" | "hitos"

export type HitoBorrador = {
  id: string
  titulo: string
  descripcion?: string
  criterio_aceptacion: string
  fecha_limite: string
  importe_centimos: number
}

export type EstadoHito = "pendiente" | "financiado" | "entregado" | "cambios_solicitados" | "aprobado" | "completado" | "cancelado" | "en_disputa"

export const MAX_HITOS = 20
export const MAX_MENSAJE_HITO = 4000
export const MIN_HITO_CENTIMOS = 50
export const MAX_COBRO_HITO_CENTIMOS = 99_999_999
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const fechaValida = (fecha: string) => /^\d{4}-\d{2}-\d{2}$/.test(fecha) && !Number.isNaN(Date.parse(`${fecha}T00:00:00Z`)) && new Date(`${fecha}T00:00:00Z`).toISOString().slice(0, 10) === fecha

export function validarFechasHitos(hitos: readonly Pick<HitoBorrador, "fecha_limite">[], fechaFinal?: string | null): string | null {
  let anterior = ""
  for (const { fecha_limite: fecha } of hitos) {
    if (!fecha) continue
    if (!fechaValida(fecha)) return "Indica una fecha válida para cada hito."
    if (fechaFinal && fecha > fechaFinal) return "La fecha de un hito no puede superar la fecha final del trabajo."
    if (fecha < anterior) return "Las fechas de los hitos deben seguir el orden de las fases."
    anterior = fecha
  }
  return null
}

export function validarHitosSugeridos(valor: unknown): string | null {
  if (!Array.isArray(valor) || valor.length > MAX_HITOS) return `Puedes proponer hasta ${MAX_HITOS} hitos.`
  const ids = new Set<string>()
  for (const h of valor) {
    if (!h || typeof h !== "object" || !uuid.test(h.id) || ids.has(h.id)) return "Cada hito debe tener un identificador único."
    ids.add(h.id)
    if (typeof h.titulo !== "string" || !h.titulo.trim() || h.titulo.length > 160) return "Escribe un título de hasta 160 caracteres para cada hito."
    if (typeof h.criterio_aceptacion !== "string" || h.criterio_aceptacion.length > 2000 || (h.descripcion != null && (typeof h.descripcion !== "string" || h.descripcion.length > 4000))) return "Revisa la descripción y el criterio de aceptación de cada hito."
    if (!Number.isSafeInteger(h.importe_centimos) || h.importe_centimos < 0 || h.importe_centimos > 999999999) return "Los importes deben ser positivos y tener como máximo dos decimales."
    if (typeof h.fecha_limite !== "string" || (h.fecha_limite !== "" && !fechaValida(h.fecha_limite))) return "Indica una fecha válida para cada hito."
  }
  return null
}

function validarRepartoHitos(hitos: HitoBorrador[], totalCentimos: number, errorSuma: string): string | null {
  if (hitos.length < 2) return "Añade al menos dos hitos o elige pago único."
  if (hitos.some(h => h.importe_centimos < MIN_HITO_CENTIMOS)) return "Cada hito debe tener un importe mínimo de 0,50 €."
  const repartido = hitos.reduce((suma, h) => suma + h.importe_centimos, 0)
  return repartido === totalCentimos ? null : errorSuma
}

function presupuestoDemandaValido(total: number) {
  return Number.isSafeInteger(total) && total >= 2 * MIN_HITO_CENTIMOS && total <= 10_000_000
}

export function presupuestoHitosEnCentimos(texto: string) {
  if (!/^\d+(?:[.,]\d{0,2})?$/.test(texto.trim())) return 0
  const centimos = Math.round(Number(texto.trim().replace(",", ".")) * 100)
  return presupuestoDemandaValido(centimos) ? centimos : 0
}

/** En una demanda se reparte el presupuesto completo. Las fechas y criterios pueden acordarse después. */
export function validarPresupuestoHitos(valor: unknown, totalCentimos: number, fechaFinal?: string | null): string | null {
  if (!presupuestoDemandaValido(totalCentimos)) {
    return "Indica un presupuesto máximo total entre 1 € y 100.000 €, con un máximo de dos decimales."
  }
  const error = validarHitosSugeridos(valor)
  if (error) return error
  const hitos = valor as HitoBorrador[]
  return validarFechasHitos(hitos, fechaFinal) || validarRepartoHitos(hitos, totalCentimos, "La suma de los hitos debe coincidir con el presupuesto máximo total.")
}

export function validarPlanHitos(valor: unknown, totalCentimos: number, fechaFinal?: string | null): string | null {
  const error = validarHitosSugeridos(valor)
  if (error) return error
  const hitos = valor as HitoBorrador[]
  const errorFechas = validarFechasHitos(hitos, fechaFinal)
  if (errorFechas) return errorFechas
  if (!Number.isSafeInteger(totalCentimos) || totalCentimos <= 0 || totalCentimos > 999999999) return "El total del presupuesto no es válido."
  const errorReparto = validarRepartoHitos(hitos, totalCentimos, "La suma de los hitos debe coincidir con el precio acordado.")
  if (errorReparto) return errorReparto
  for (const h of hitos) {
    if (!h.criterio_aceptacion.trim()) return "Indica qué debe entregarse para aprobar cada hito."
    if (!fechaValida(h.fecha_limite)) return "Indica la fecha prevista de cada hito."
  }
  // Same current client tariff snapshotted by iniciar_contrato_hitos in SQL.
  // The database also checks the actual remaining fee allocation on amendments.
  const comisionCliente = Math.max(Math.round(totalCentimos / 10), 200)
  if (repartirComisionesHitos(hitos, comisionCliente, 0).some(h => h.importe_centimos + h.comision_cliente_centimos > MAX_COBRO_HITO_CENTIMOS)) {
    return "El cobro de un hito, incluidos los gastos de servicio del cliente, no puede superar 999.999,99 €. Divide ese importe en más hitos."
  }
  return null
}

/** Allocate the contract fee once; put the cent remainder on its last stage. */
export function repartirComisionesHitos(hitos: HitoBorrador[], comisionClienteCentimos: number, comisionProveedorCentimos: number) {
  const total = hitos.reduce((sum, h) => sum + h.importe_centimos, 0)
  const error = validarHitosSugeridos(hitos)
  if (error) throw new Error(error)
  if (!hitos.length || total <= 0 || hitos.some(h => h.importe_centimos <= 0)) throw new Error("Los importes deben ser positivos.")
  if (![comisionClienteCentimos, comisionProveedorCentimos].every(n => Number.isSafeInteger(n) && n >= 0) || comisionProveedorCentimos > total) throw new Error("Las comisiones del contrato no son válidas.")
  let clienteAsignado = 0
  let proveedorAsignado = 0
  let acumulado = 0
  return hitos.map((h, i) => {
    acumulado += h.importe_centimos
    const ultimo = i === hitos.length - 1
    const cliente = (ultimo ? comisionClienteCentimos : Number(BigInt(comisionClienteCentimos) * BigInt(acumulado) / BigInt(total))) - clienteAsignado
    const proveedor = (ultimo ? comisionProveedorCentimos : Number(BigInt(comisionProveedorCentimos) * BigInt(acumulado) / BigInt(total))) - proveedorAsignado
    clienteAsignado += cliente
    proveedorAsignado += proveedor
    return { ...h, comision_cliente_centimos: cliente, comision_proveedor_centimos: proveedor }
  })
}
