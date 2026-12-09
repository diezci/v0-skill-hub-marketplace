import type { Traductor } from "@/lib/i18n"

export type EstadoMatchingCliente = {
  estado: "pendiente" | "terminado" | "revision" | "con_ofertas"
  avisados: number
}

export function textoEstadoMatching(matching: EstadoMatchingCliente | null | undefined, t: Traductor) {
  if (!matching) return ""
  const { avisados, estado } = matching
  const avisos = avisados === 0 ? "" : avisados === 1 ? t("1 proveedor avisado.") : t("{count} proveedores avisados.", { count: avisados })
  if (estado === "con_ofertas") return t("Ya has recibido ofertas para esta solicitud.")
  if (estado === "revision") return [avisos, t("Estamos comprobando el envío de los avisos.")].filter(Boolean).join(" ")
  if (estado === "pendiente" && avisados < 3) return [avisos, t("Buscando proveedores para tu solicitud…")].filter(Boolean).join(" ")
  return avisos || t("No hemos encontrado proveedores disponibles para esta solicitud.")
}
