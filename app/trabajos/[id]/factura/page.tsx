import { getT } from "@/lib/i18n-servidor"
import { ajustesContracargo } from "@/lib/ajustes-contracargo"
import { createClient } from "@/lib/supabase/server"
import { notFound } from "next/navigation"
import Link from "next/link"
import { BotonImprimir } from "@/components/boton-imprimir"
import { AdjuntosLista } from "@/components/adjuntos-lista"
import { DiimeLogo } from "@/components/diime-logo"
import {
  PLATFORM_CONFIG,
  calcularTotalCliente,
  calcularPagoProveedor,
  desglosarIvaIncluido,
} from "@/lib/comisiones"
import { obtenerDatosContratacion, formatearEuros, formatearFechaLarga, etiquetaMateriales } from "../datos"

// Lee la sesión: siempre dinámico (nunca shell estático).
export const dynamic = "force-dynamic"

export async function generateMetadata() {
  const { t } = await getT()
  return { title: t("Justificante y desglose fiscal | Diime") }
}

type DatosFacturacion = {
  empresa_nombre: string | null
  empresa_cif: string | null
  empresa_ubicacion: string | null
  empresa_email: string | null
  persona_nombre: string | null
  persona_apellido: string | null
  persona_documento: string | null
  persona_cargo: string | null
} | null

/** Identifica a las partes del servicio sin presentar el justificante como su factura fiscal. */
async function ParteFactura({
  titulo,
  facturacion,
  perfil,
  emailFallback,
}: {
  titulo: string
  facturacion: DatosFacturacion
  perfil: { nombre?: string | null; apellido?: string | null; ubicacion?: string | null } | null
  emailFallback?: string | null
}) {
  const { t } = await getT()

  const esEmpresa = !!facturacion?.empresa_nombre
  const persona = [facturacion?.persona_nombre ?? perfil?.nombre, facturacion?.persona_apellido ?? perfil?.apellido]
    .filter(Boolean)
    .join(" ")

  return (
    <div className="min-w-0 break-words">
      <p className="text-xs uppercase tracking-wide text-muted-foreground mb-1">{titulo}</p>
      {esEmpresa ? (
        <>
          <p className="font-medium">{facturacion!.empresa_nombre}</p>
          {facturacion!.empresa_cif && <p className="text-muted-foreground">CIF: {facturacion!.empresa_cif}</p>}
          {facturacion!.empresa_ubicacion && (
            <p className="text-muted-foreground">{facturacion!.empresa_ubicacion}</p>
          )}
          {facturacion!.empresa_email && <p className="text-muted-foreground break-all">{facturacion!.empresa_email}</p>}
          {persona && (
            <p className="text-muted-foreground mt-1">
              {t("En su nombre:")}{" "}{persona}
              {facturacion!.persona_cargo ? ` (${facturacion!.persona_cargo})` : ""}
            </p>
          )}
        </>
      ) : (
        <>
          <p className="font-medium">{persona}</p>
          {facturacion?.persona_documento && (
            <p className="text-muted-foreground">NIF: {facturacion.persona_documento}</p>
          )}
          {emailFallback && <p className="text-muted-foreground break-all">{emailFallback}</p>}
          {perfil?.ubicacion && <p className="text-muted-foreground">{perfil.ubicacion}</p>}
        </>
      )}
    </div>
  )
}

async function DetalleIvaDiime({ importe, titulo, previsto = false, liquidacionPendiente = false }: { importe: number; titulo: string; previsto?: boolean; liquidacionPendiente?: boolean }) {
  const { t, idioma } = await getT()
  // The fee is the recorded gross commission, never the service price or
  // Checkout total. Splitting included VAT does not add anything to the charge.
  const desglose = desglosarIvaIncluido(importe)
  const filas = [
    [t("Base imponible"), formatearEuros(desglose.baseImponible, idioma)],
    [t("Tipo de IVA"), `${PLATFORM_CONFIG.ivaDiimePorcentaje} %`],
    [t("Cuota de IVA"), formatearEuros(desglose.cuotaIva, idioma)],
    [t("Total gastos Diime (IVA incluido)"), formatearEuros(desglose.total, idioma)],
  ]

  return (
    <section aria-label={titulo} className="space-y-2 bg-muted/20 px-4 py-3 text-sm">
      <h3 className="font-medium">{titulo}</h3>
      {previsto && <p className="text-xs text-muted-foreground">{t("Desglose previsto. Este pago todavía no se ha cobrado.")}</p>}
      {liquidacionPendiente && <p className="text-xs text-muted-foreground">{t("Desglose de liquidación pendiente de confirmación.")}</p>}
      <dl className="space-y-1.5">
        {filas.map(([etiqueta, valor], index) => (
          <div key={etiqueta} className={`grid grid-cols-[minmax(0,1fr)_auto] gap-4 ${index === filas.length - 1 ? "border-t pt-2 font-semibold" : "text-muted-foreground"}`}>
            <dt>{etiqueta}</dt>
            <dd className="whitespace-nowrap tabular-nums">{valor}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

const ETIQUETA_ESTADO_PAGO: Record<string, string> = {
  pendiente: "Pendiente de pago",
  fondos_retenidos: "Pagado · pendiente de liquidación",
  liquidando: "Procesando reembolso/transferencia",
  completado: "Pagado · liberado al profesional",
  reembolsado: "Reembolsado al cliente",
  disputa: "Congelado por disputa",
}

function importeRegistrado(valor: unknown): number | null {
  if ((typeof valor !== "number" && typeof valor !== "string") || (typeof valor === "string" && !valor.trim())) return null
  const importe = Number(valor)
  return Number.isFinite(importe) && importe >= 0 ? importe : null
}

export default async function FacturaPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ vista?: string | string[] }>
}) {
  const { t, idioma } = await getT()

  const { id } = await params
  const consulta = await searchParams
  const datos = await obtenerDatosContratacion(id)
  if (!datos) notFound()
  function noDisponible() {
    const vista = Array.isArray(consulta.vista) ? consulta.vista[0] : consulta.vista
    return (
      <main className="container mx-auto max-w-3xl px-4 pb-16 pt-24">
        <p role="alert">{t("No se pudo cargar el justificante.")}</p>
        <form method="get" className="mt-4">
          {(vista === "cliente" || vista === "proveedor") && <input type="hidden" name="vista" value={vista} />}
          <button type="submit" className="text-sm text-primary underline">{t("Reintentar")}</button>
        </form>
      </main>
    )
  }
  if (datos === "no_disponible") return noDisponible()

  const {
    trabajo,
    cliente,
    profesional,
    oferta,
    solicitud,
    escrow,
    esCliente,
    esProfesional,
    esAdmin,
    contratado,
    facturacionCliente,
    facturacionProfesional,
  } = datos
  const vistaSolicitada = Array.isArray(consulta.vista) ? consulta.vista[0] : consulta.vista
  const vistaAdmin =
    esAdmin && contratado && (vistaSolicitada === "cliente" || vistaSolicitada === "proveedor")
      ? vistaSolicitada
      : "completa"
  // La query solo cambia el documento para un admin. Cliente y profesional no
  // pueden usarla para ver la parte económica ajena.
  const mostrarCliente = esAdmin ? vistaAdmin !== "proveedor" : esCliente
  const mostrarProveedor = esAdmin ? vistaAdmin !== "cliente" : esProfesional
  const cancelado = trabajo.estado === "cancelado" || trabajo.estado === "rechazado"
  if (trabajo.modalidad_pago === "hitos") {
    const estados: Record<string, string> = { pendiente: "Pendiente de aportar", financiado: "Pagado · pendiente de entrega", entregado: "Entrega pendiente de aprobación", cambios_solicitados: "Cambios solicitados", aprobado: "Liquidación en curso", completado: "Liquidado", cancelado: "Cancelado", en_disputa: "En disputa" }
    return <main className="container mx-auto max-w-3xl px-4 pb-16 pt-24">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 print:hidden"><Link className="text-sm text-primary underline" href={`/trabajos/${trabajo.id}/hitos`}>{t("Volver al plan de hitos")}</Link><BotonImprimir /></div>
      <article className="space-y-6 rounded-2xl border bg-card p-4 sm:p-8">
        <header className="flex justify-between gap-4 border-b pb-5"><div><h1 className="text-2xl font-bold">{t("Contrato y pagos por hitos")}</h1><p className="mt-1 text-muted-foreground">{trabajo.titulo}</p><p className="mt-2 text-xs text-muted-foreground">Ref. {trabajo.id} · {t("Versión {numero}", { numero: trabajo.plan_version })}</p></div><DiimeLogo className="h-10 w-10 shrink-0" /></header>
        <div className="grid gap-6 text-sm sm:grid-cols-2"><ParteFactura titulo={t("Cliente")} facturacion={facturacionCliente} perfil={cliente} emailFallback={cliente?.email} /><ParteFactura titulo={t("Proveedor")} facturacion={facturacionProfesional} perfil={profesional} emailFallback={profesional?.email} /></div>
        <div className="rounded-xl bg-muted/40 p-4"><p className="text-sm text-muted-foreground">{t("Precio acordado del servicio")}</p><p className="text-2xl font-semibold">{formatearEuros(Number(trabajo.precio_acordado), idioma)}</p><p className="mt-2 text-sm text-muted-foreground">{cancelado ? t("Contrato cancelado. No hay que aportar dinero para los hitos pendientes.") : t("Cada etapa se paga antes de comenzar y se liquida tras aprobar su entrega. Los hitos pendientes todavía no se han cobrado.")}</p></div>
        <ol className="space-y-4">
          {datos.hitos.map((hito: any) => {
            const pago = datos.escrows.find((pago: any) => pago.hito_id === hito.id && pago.fecha_retencion)
            // El cierre del contrato no anula los cobros ni los reembolsos de otros hitos.
            const sinCobro = !pago && (cancelado || hito.estado === "cancelado")
            const liquidado = pago?.liquidacion_estado === "completada"
            const comisionClienteHito = pago ? Number(pago.comision_cliente) : Number(hito.comision_cliente_centimos) / 100
            const comisionProveedorHito = pago ? Number(pago.comision_proveedor) : Number(hito.comision_proveedor_centimos) / 100
            return <li key={hito.id} className="break-inside-avoid rounded-xl border p-4">
              <div className="flex flex-wrap justify-between gap-2"><h2 className="font-semibold">{hito.orden}. {hito.titulo}</h2><span className="text-sm text-muted-foreground">{sinCobro ? t("Cancelado sin pago") : t(estados[hito.estado] || hito.estado)}</span></div>
              <p className="mt-2 text-sm">{hito.criterio_aceptacion}</p><p className="mt-1 text-xs text-muted-foreground">{t("Fecha prevista")}: {formatearFechaLarga(hito.fecha_limite, idioma)}</p>
              <dl className="mt-4 space-y-2 text-sm"><div className="flex justify-between gap-4"><dt>{t("Servicio")}</dt><dd>{formatearEuros(hito.importe_centimos / 100, idioma)}</dd></div>
                {mostrarCliente && !sinCobro && <><div className="flex justify-between gap-4"><dt>{t("Gastos Diime del cliente (IVA incluido)")}</dt><dd>{formatearEuros(comisionClienteHito, idioma)}</dd></div><div className="flex justify-between gap-4 font-medium"><dt>{t(pago ? "Importe cobrado" : "Total pendiente de aportar")}</dt><dd>{formatearEuros(pago ? Number(pago.monto) : hito.importe_centimos / 100 + comisionClienteHito, idioma)}</dd></div></>}
                {mostrarProveedor && !sinCobro && <><div className="flex justify-between gap-4"><dt>{t("Gastos Diime del proveedor (IVA incluido)")}</dt><dd>{formatearEuros(comisionProveedorHito, idioma)}</dd></div><div className="flex justify-between gap-4 font-medium"><dt>{t(liquidado ? "Neto liquidado al proveedor" : "Neto previsto del proveedor")}</dt><dd>{formatearEuros(pago ? Number(pago.pago_neto_proveedor) : hito.importe_centimos / 100 - comisionProveedorHito, idioma)}</dd></div></>}
                {Number(pago?.monto_reembolsado) > 0 && <div className="flex justify-between gap-4"><dt>{t(liquidado ? "Reembolso registrado" : "Reembolso pendiente de confirmación")}</dt><dd>{formatearEuros(Number(pago.monto_reembolsado), idioma)}</dd></div>}
              </dl>
              {pago && <p className="mt-3 break-all text-xs text-muted-foreground">{t("Pago")} {pago.id} · {formatearFechaLarga(pago.fecha_retencion, idioma)}{pago.stripe_transfer_id ? ` · ${t("Transferencia a la cuenta Stripe del proveedor registrada")}` : ""}</p>}
              {mostrarCliente && !sinCobro && <div className="mt-3"><DetalleIvaDiime importe={comisionClienteHito} titulo={t("IVA de los gastos del cliente")} previsto={!pago} /></div>}
              {mostrarProveedor && !sinCobro && <div className="mt-3"><DetalleIvaDiime importe={comisionProveedorHito} titulo={t("IVA de los gastos del proveedor")} previsto={!pago} liquidacionPendiente={Boolean(pago && !liquidado)} /></div>}
            </li>
          })}
        </ol>
        <p className="border-t pt-4 text-xs text-muted-foreground">{t("Este documento resume las condiciones y los pagos registrados. La transferencia a la cuenta Stripe del proveedor no acredita el ingreso en su banco. No sustituye la factura fiscal del servicio.")}</p>
      </article>
    </main>
  }
  // Un intento de Checkout cancelado puede dejar un escrow sin cobro. En cambio,
  // un pago tardío reembolsado conserva su justificante aunque el trabajo se cancelara.
  const canceladoSinPago = cancelado && !contratado
  const tituloDocumento = canceladoSinPago
    ? t("Contratación cancelada sin pago")
    : contratado ? t("Justificante de pago y desglose fiscal") : t("Propuesta y términos")
  const { comisionCliente, totalCliente } = calcularTotalCliente(trabajo.precio_acordado || 0)
  const baseOriginal = Number(escrow?.monto_base ?? trabajo.precio_acordado ?? 0)
  const liquidacionProveedorActual = calcularPagoProveedor(baseOriginal)
  const comisionProveedorOferta = importeRegistrado(oferta?.comision_proveedor_prevista)
  const pagoNetoProveedorOferta = importeRegistrado(oferta?.pago_neto_proveedor_previsto)
  const liquidacionOfertaValida =
    comisionProveedorOferta !== null &&
    pagoNetoProveedorOferta !== null &&
    Math.round((comisionProveedorOferta + pagoNetoProveedorOferta) * 100) === Math.round(baseOriginal * 100)
  const comisionProveedor = liquidacionOfertaValida
    ? comisionProveedorOferta
    : liquidacionProveedorActual.comisionProveedor
  const pagoNeto = liquidacionOfertaValida ? pagoNetoProveedorOferta : liquidacionProveedorActual.pagoNeto
  const reembolsoCliente = Number(escrow?.monto_reembolsado ?? 0)
  const liquidacionCerrada = escrow?.liquidacion_estado === "completada" || ["completado", "reembolsado", "liberado"].includes(escrow?.estado)
  let contracargo: { revertido: boolean } | undefined
  if (liquidacionCerrada && escrow?.id) {
    const db = await createClient()
    if (!db) return noDisponible()
    try {
      contracargo = (await ajustesContracargo(db, [escrow.id])).get(escrow.id)
    } catch {
      return noDisponible()
    }
  }
  const liquidacionEnCurso = escrow?.estado === "liquidando" || escrow?.liquidacion_estado === "procesando"
  const brutoProveedor = liquidacionEnCurso
    ? importeRegistrado(escrow?.monto_bruto_proveedor)
    : liquidacionCerrada
      ? Number(escrow?.monto_bruto_proveedor ?? Math.max(baseOriginal - reembolsoCliente, 0))
      : baseOriginal
  const reembolsoPendiente = reembolsoCliente > 0 && !liquidacionCerrada
  // A persisted payment with missing history cannot be reconstructed from
  // current tariffs or from an offer. Unknown amounts remain explicitly unknown.
  const comisionProveedorReal = escrow ? importeRegistrado(escrow.comision_proveedor) : comisionProveedor
  const pagoNetoReal = escrow ? importeRegistrado(escrow.pago_neto_proveedor) : pagoNeto
  // Las liquidaciones históricas conservan sus importes. No se les aplica
  // la tarifa vigente ni se deduce una comisión a partir del saldo restante.
  const hayReembolsoLiquidado = liquidacionCerrada && reembolsoCliente > 0
  const totalClienteOriginal = escrow ? importeRegistrado(escrow.monto) : totalCliente
  // Antes de la transferencia, la misma devolución bancaria ya figura en
  // monto_reembolsado. Después, se conserva íntegra la liquidación original.
  const importeDevuelto = contracargo ? totalClienteOriginal : reembolsoCliente
  const cobroHistorico = hayReembolsoLiquidado || !!contracargo
  const comisionClienteOriginal = escrow ? importeRegistrado(escrow.comision_cliente) : comisionCliente
  const reembolsoIntegro = hayReembolsoLiquidado && totalClienteOriginal !== null &&
    Math.round(reembolsoCliente * 100) === Math.round(totalClienteOriginal * 100)
  const comisionClienteRetenida = hayReembolsoLiquidado ? importeRegistrado(escrow?.comision_cliente_retenida) : null
  const porcentajeProveedorOferta = importeRegistrado(oferta?.comision_proveedor_porcentaje)
  const minimoProveedorOferta = importeRegistrado(oferta?.comision_proveedor_minima)
  const mostrarTarifaProveedorOferta =
    !escrow &&
    porcentajeProveedorOferta !== null &&
    minimoProveedorOferta !== null
  const anio = new Date(escrow?.fecha_retencion || trabajo.created_at).getFullYear()
  const numero = `${contratado ? "JUST" : "PROP"}-${anio}-${String(trabajo.id).slice(0, 8).toUpperCase()}`
  const fechaEmision = escrow?.fecha_retencion || trabajo.created_at
  const calendarioCondicionadoAlPago = !contratado && !cancelado
  const plazo = oferta?.tiempo_estimado
    ? t(calendarioCondicionadoAlPago ? "{cantidad} {unidad} desde la confirmación del pago" : "{cantidad} {unidad} desde el inicio del trabajo", { cantidad: oferta.tiempo_estimado, unidad: t(oferta.unidad_tiempo || "días") })
    : t("Según lo acordado entre las partes")

  return (
    <div className="diime-justificante container mx-auto px-4 pt-24 pb-16 max-w-3xl">
      <style>{`@media print {
        header, footer, .no-print { display: none !important }
        body { background: white }
        .diime-justificante {
          color: #111; color-scheme: light;
          --foreground: #111; --card: #fff; --card-foreground: #111;
          --muted: #f3f3f3; --muted-foreground: #444; --border: #d4d4d4;
          --primary: #166534; --primary-foreground: #fff;
        }
        .diime-justificante section[aria-label] { break-inside: avoid }
        .diime-justificante .diime-reembolso { color: #1e3a8a !important }
      }`}</style>

      <div className="flex items-start justify-between mb-8 no-print">
        <Link className="text-sm text-primary underline" href={esCliente ? "/mis-solicitudes" : esProfesional ? "/mis-trabajos" : "/admin/trabajos"}>{t("Volver")}</Link>
        <BotonImprimir />
      </div>

      <div className="rounded-xl border bg-card p-4 sm:p-8 md:p-10 space-y-8 print:border-0 print:p-0">
        {/* Cabecera */}
        <div className="flex items-start justify-between border-b pb-6">
          <div>
            <h1 className="text-2xl font-bold">{tituloDocumento}</h1>
            <p className="text-sm text-muted-foreground mt-1">
              {t("Ref.")}{" "}{numero} {" "}{t("· Generado el")}{" "}
              {formatearFechaLarga(fechaEmision, idioma)}
            </p>
            {esAdmin && vistaAdmin !== "completa" && (
              <p className="text-xs font-medium text-primary mt-1">
                {t("Vista administrativa ·")}{" "}{vistaAdmin === "cliente" ? t("Cliente") : t("Proveedor")}
              </p>
            )}
            <p className="text-sm font-medium mt-1">
              {t("Estado del pago:")}{" "}
              {canceladoSinPago ? t("Cancelado sin pago") : contracargo ? t("Pago devuelto por contracargo bancario") : escrow?.estado ? t(ETIQUETA_ESTADO_PAGO[escrow.estado] || escrow.estado) : t("Pendiente de pago")}
            </p>
          </div>
          <div className="text-right">
            <DiimeLogo className="ml-auto h-10 w-10" />
            <p className="text-sm font-semibold mt-2">{t("Diime")}</p>
            <p className="text-xs text-muted-foreground">diime.es · contacto@diime.es</p>
          </div>
        </div>

        {!canceladoSinPago && escrow?.liquidacion_estado === "error" && <div role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          <p className="font-medium">{t("La liquidación necesita atención")}</p>
          <p>{t("Contacta con Diime para revisar la liquidación pendiente.")}</p>
        </div>}

        {/* Si una parte actúa por una empresa se identifica también a su representante. */}
        <div className="grid sm:grid-cols-2 gap-4 text-sm">
          <ParteFactura
            titulo={t("Cliente")}
            facturacion={facturacionCliente}
            perfil={cliente}
            emailFallback={cliente?.email}
          />
          <ParteFactura
            titulo={t("Proveedor del servicio")}
            facturacion={facturacionProfesional}
            perfil={profesional}
            emailFallback={profesional?.email}
          />
        </div>

        {/* Detalle de la propuesta aceptada. Tras el pago pasa a ser el servicio contratado. */}
        <section className="text-sm space-y-3">
          <h2 className="font-semibold text-base">
            {contratado ? t("Detalle del servicio contratado") : t("Detalle de la propuesta aceptada")}
          </h2>
          <p className="font-medium">{trabajo.titulo}</p>
          {solicitud?.descripcion && (
            <p className="text-muted-foreground">
              <span className="font-medium text-foreground">{t("Necesidad publicada por el cliente:")}{" "}</span>
              {solicitud.descripcion}
            </p>
          )}
          {Array.isArray(solicitud?.archivos) && solicitud.archivos.length > 0 && (
            <div>
              <p className="text-xs font-medium text-muted-foreground mb-1.5">
                {t("Adjuntos de la publicación de la demanda")}</p>
              <AdjuntosLista archivos={solicitud.archivos} />
            </div>
          )}
          <div className="rounded-lg border p-4 space-y-2 bg-muted/20">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">
              {t("Propuesta del profesional aceptada por el cliente")}</p>
            {(oferta?.descripcion || trabajo.descripcion) && (
              <p>
                <span className="font-medium">{t("Servicio incluido:")}{" "}</span>
                <span className="text-muted-foreground">{oferta?.descripcion || trabajo.descripcion}</span>
              </p>
            )}
            <p>
              <span className="font-medium">{t("Materiales:")} </span>
              <span className="text-muted-foreground">{etiquetaMateriales(oferta?.materiales_incluidos, idioma)}</span>
            </p>
            {oferta?.notas && (
              <p>
                <span className="font-medium">{t("Notas del profesional:")}{" "}</span>
                <span className="text-muted-foreground">{oferta.notas}</span>
              </p>
            )}
            {Array.isArray(oferta?.archivos) && oferta.archivos.length > 0 && (
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-1.5">{t("Adjuntos de la oferta aceptada")}</p>
                <AdjuntosLista archivos={oferta.archivos} />
              </div>
            )}
          </div>
          <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-2">
            <div className="flex flex-col gap-1 sm:block">
              <dt className="text-muted-foreground">{t("Lugar de realización / entrega")}</dt>
              <dd className="font-medium">{trabajo.ubicacion || solicitud?.ubicacion || t("A convenir")}</dd>
            </div>
            <div className="flex flex-col gap-1 sm:block">
              <dt className="text-muted-foreground">{t("Plazo estimado")}</dt>
              <dd className="font-medium">{plazo}</dd>
            </div>
            <div className="flex flex-col gap-1 sm:block">
              <dt className="text-muted-foreground">{t("Fecha de inicio")}</dt>
              <dd className="font-medium">{calendarioCondicionadoAlPago ? t("Al confirmarse el pago") : formatearFechaLarga(trabajo.fecha_inicio, idioma)}</dd>
            </div>
            <div className="flex flex-col gap-1 sm:block">
              <dt className="text-muted-foreground">{t("Entrega estimada")}</dt>
              <dd className="font-medium">{calendarioCondicionadoAlPago ? t("Se calcula al pagarse, según el plazo aceptado") : formatearFechaLarga(trabajo.fecha_estimada_fin, idioma)}</dd>
            </div>
            <div className="flex flex-col gap-1 sm:block">
              <dt className="text-muted-foreground">{t("Condiciones de pago")}</dt>
              <dd className="font-medium">
                {oferta?.condiciones_pago || t("Pago único por adelantado mediante Stripe; transferencia aplazada hasta la confirmación o resolución")}
              </dd>
            </div>
          </dl>
          <p className="text-xs text-muted-foreground">
            {t("Al aceptar la puja, el cliente aceptó este detalle del servicio tal y como lo propuso el profesional. Todo lo no incluido expresamente queda fuera del encargo.")}</p>
        </section>

        {/* Concepto. Privacidad económica: los gastos de servicio del cliente
            y su total solo los ve el cliente (y un admin); el profesional ve
            su liquidación, nunca lo que Diime cobra al cliente. */}
        <section className="text-sm">
          <h2 className="font-semibold text-base mb-3">{canceladoSinPago ? t("Precio acordado del servicio") : t("Importe")}</h2>
          <div className="rounded-lg border divide-y">
            <div className="grid grid-cols-[1fr_auto] gap-4 px-4 py-2.5">
              <div>
                <p className="font-medium">{trabajo.titulo}</p>
                <p className="text-muted-foreground text-xs mt-0.5">
                  {canceladoSinPago ? t("Cancelado sin pago") : contratado ? t("Servicio profesional contratado") : t("Servicio pendiente de pago")} {" "}{t("· Precio final indicado por el proveedor · Ref. TRB-")}{String(trabajo.id).slice(0, 8).toUpperCase()}
                </p>
              </div>
              <span className="font-medium">{formatearEuros(baseOriginal, idioma)}</span>
            </div>
            {mostrarCliente && !canceladoSinPago && (
              <>
                <div className="grid grid-cols-[1fr_auto] gap-4 px-4 py-2.5">
                  <span>
                    {cobroHistorico ? t("Gastos de servicio Diime cobrados al pagar (IVA del") : t("Gastos de servicio Diime (IVA del")}{" "}{PLATFORM_CONFIG.ivaDiimePorcentaje} {" "}{t("% incluido)")}{!escrow && (
                      <> ({PLATFORM_CONFIG.comisionClientePorcentaje}{t("%, mín.")}{" "}{formatearEuros(PLATFORM_CONFIG.comision_minima, idioma)})</>
                    )}
                  </span>
                  <span className="font-medium">{comisionClienteOriginal !== null ? formatearEuros(comisionClienteOriginal, idioma) : t("Desglose original no disponible")}</span>
                </div>
                {comisionClienteOriginal !== null && <DetalleIvaDiime importe={comisionClienteOriginal} titulo={cobroHistorico ? t("Gastos Diime del cliente cobrados al pagar") : t("Gastos Diime del cliente")} previsto={!contratado} />}
                <div className="grid grid-cols-[1fr_auto] gap-4 px-4 py-3 bg-muted/40">
                  <span className="font-semibold">
                    {contracargo ? t("Pago original del cliente") : contratado ? t("Total pagado por el cliente") : t("Total pendiente de pago por el cliente")}
                  </span>
                  <span className="font-bold text-lg">{totalClienteOriginal !== null ? formatearEuros(totalClienteOriginal, idioma) : t("No consta")}</span>
                </div>
                {(contracargo || reembolsoCliente > 0) && (
                  <>
                    <div className="diime-reembolso grid grid-cols-[1fr_auto] gap-4 px-4 py-2.5 text-blue-700 dark:text-blue-300">
                      <span>{contracargo ? t("Importe devuelto por el banco") : reembolsoPendiente ? t("Reembolso previsto") : reembolsoIntegro ? t("Reembolso íntegro del pago") : t("Reembolso registrado")}</span>
                      <span className="font-medium">{importeDevuelto !== null ? `−${formatearEuros(importeDevuelto, idioma)}` : t("No consta")}</span>
                    </div>
                    {hayReembolsoLiquidado && !contracargo && (
                      <>
                        <div className="grid grid-cols-[1fr_auto] gap-4 px-4 py-2.5">
                          <span>{t("Gastos de servicio Diime retenidos tras el reembolso")}</span>
                          <span className="font-medium">{comisionClienteRetenida !== null ? formatearEuros(comisionClienteRetenida, idioma) : t("No consta")}</span>
                        </div>
                        {comisionClienteRetenida !== null && <DetalleIvaDiime importe={comisionClienteRetenida} titulo={t("Gastos Diime del cliente retenidos tras el reembolso")} />}
                      </>
                    )}
                    <div className="grid grid-cols-[1fr_auto] gap-4 px-4 py-2.5">
                      <span className="font-semibold">{reembolsoPendiente ? t("Coste previsto tras la liquidación") : t("Coste final tras la resolución")}</span>
                      <span className="font-semibold">{totalClienteOriginal !== null && importeDevuelto !== null ? formatearEuros(totalClienteOriginal - importeDevuelto, idioma) : t("No consta")}</span>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-2">
            {t("El precio del servicio es el importe final indicado por el proveedor e incluye los impuestos que le correspondan. Diime no calcula ni retiene esos impuestos.")}</p>
        </section>

        {/* Liquidación del profesional: solo la ve el profesional (y un admin). */}
        {mostrarProveedor && !canceladoSinPago && (
          <section className="text-sm">
            <h2 className="font-semibold text-base mb-3">{contracargo?.revertido ? t("Liquidación original del profesional") : t("Liquidación del profesional")}</h2>
            <div className="rounded-lg border divide-y">
              <div className="flex justify-between px-4 py-2.5">
                <span>{liquidacionEnCurso ? t("Importe bruto previsto en la liquidación") : reembolsoCliente > 0 ? t("Importe bruto adjudicado tras la resolución") : t("Precio del servicio")}</span>
                <span className="font-medium">{brutoProveedor !== null ? formatearEuros(brutoProveedor, idioma) : t("No consta")}</span>
              </div>
              <div className="flex justify-between px-4 py-2.5">
                <span>
                  {t("Gastos de servicio Diime (IVA del")}{" "}{PLATFORM_CONFIG.ivaDiimePorcentaje} {" "}{t("% incluido)")}{mostrarTarifaProveedorOferta && (
                    <> ({porcentajeProveedorOferta}{t("%, mín.")}{" "}{formatearEuros(minimoProveedorOferta, idioma)})</>
                  )}
                </span>
                <span className="font-medium text-destructive">
                  {comisionProveedorReal !== null ? `−${formatearEuros(comisionProveedorReal, idioma)}` : t("No consta")}
                </span>
              </div>
              {comisionProveedorReal !== null && <DetalleIvaDiime importe={comisionProveedorReal} titulo={t("Gastos Diime del proveedor")} previsto={!contratado} liquidacionPendiente={liquidacionEnCurso} />}
              <div className="flex justify-between px-4 py-3 bg-muted/40">
                <span className="font-semibold">
                  {contracargo?.revertido ? t("Neto transferido originalmente") : contracargo ? t("Neto tras el contracargo") : contratado ? t("Neto a percibir por el profesional") : t("Neto previsto para el profesional")}
                </span>
                <span className="font-bold">{pagoNetoReal !== null ? formatearEuros(pagoNetoReal, idioma) : t("No consta")}</span>
              </div>
              {contracargo?.revertido && (
                <>
                  <div className="diime-reembolso flex justify-between gap-4 px-4 py-2.5 text-blue-700 dark:text-blue-300">
                    <span>{t("Reversión de la transferencia")}</span>
                    <span className="font-medium">{pagoNetoReal !== null ? `−${formatearEuros(pagoNetoReal, idioma)}` : t("No consta")}</span>
                  </div>
                  <div className="flex justify-between gap-4 px-4 py-3 font-semibold">
                    <span>{t("Neto tras el contracargo")}</span>
                    <span>{pagoNetoReal !== null ? formatearEuros(0, idioma) : t("No consta")}</span>
                  </div>
                </>
              )}
            </div>
            {escrow?.fecha_liberacion && (
              <p className="text-xs text-muted-foreground mt-2">
                {contracargo?.revertido ? t("Transferencia original del") : t("Pago liberado al profesional el")}{" "}{formatearFechaLarga(escrow.fecha_liberacion, idioma)}.
              </p>
            )}
          </section>
        )}
        {mostrarCliente && !canceladoSinPago && !contracargo && reembolsoCliente > 0 && (
          <div className="rounded-lg border border-blue-500/30 bg-blue-500/5 p-3 text-xs text-muted-foreground">
            {reembolsoPendiente ? t("Reembolso al cliente pendiente de confirmación:") : t("Reembolsado al cliente:")}{" "}{formatearEuros(reembolsoCliente, idioma)}{escrow.fecha_reembolso ? ` ${t("el {fecha}", { fecha: formatearFechaLarga(escrow.fecha_reembolso, idioma) })}` : ""}.
            {reembolsoIntegro && (
              <> {" "}{t("Esta operación se reembolsó íntegramente.")}</>
            )}
            {comisionClienteRetenida === 0 && (
              <> {" "}{t("No se han retenido gastos de servicio al cliente.")}</>
            )}
            {comisionClienteRetenida !== null && comisionClienteRetenida > 0 && (
              <> {" "}{t("Gastos de servicio del cliente retenidos por Diime: {comision}.", { comision: formatearEuros(comisionClienteRetenida, idioma) })}</>
            )}
          </div>
        )}

        {!canceladoSinPago && <section className="rounded-lg border border-primary/20 bg-primary/5 p-4 text-sm space-y-2">
          <h2 className="font-semibold text-base">{t("Responsabilidades fiscales")}</h2>
          <p className="text-muted-foreground">
            <span className="font-medium text-foreground">{t("Servicios de Diime:")}{" "}</span>
            {t("los gastos de servicio mostrados en este documento incluyen el IVA del")}{" "}
            {PLATFORM_CONFIG.ivaDiimePorcentaje} {" "}{t("%. Diime es responsable de declarar el IVA correspondiente a sus propias comisiones.")}</p>
          <p className="text-muted-foreground">
            <span className="font-medium text-foreground">{t("Servicio profesional:")}{" "}</span>
            {t("el proveedor es quien presta el servicio y quien debe determinar su tratamiento fiscal, emitir la factura al cliente y declarar e ingresar el IVA cuando corresponda. Diime no emite esa factura ni declara el IVA del proveedor.")}</p>
          <p className="text-xs text-muted-foreground">
            {t("Este documento acredita la contratación, el pago y la liquidación, pero no sustituye las facturas fiscales que deban emitir Diime y el proveedor por sus respectivos servicios.")}</p>
        </section>}

        {/* Términos y condiciones del servicio (antes en un contrato aparte) */}
        {!canceladoSinPago && <section className="text-sm space-y-2 border-t pt-6">
          <h2 className="font-semibold text-base">{t("Términos y condiciones")}</h2>
          <ul className="list-disc pl-5 space-y-1.5 text-muted-foreground">
            <li>
              {t("El importe abonado por el cliente queda")}{" "}
              <span className="font-medium text-foreground">{t("cobrado mediante Stripe con la transferencia aplazada")}</span> {" "}{t("y solo se abona al profesional cuando el cliente confirma la entrega del trabajo.")}</li>
            <li>
              {hayReembolsoLiquidado
                ? reembolsoIntegro
                  ? t("Esta operación se reembolsó íntegramente.")
                  : t("El reembolso y los gastos de servicio de esta operación son los registrados en el desglose de este justificante.")
                : t("Cualquiera de las partes puede solicitar una cancelación de mutuo acuerdo antes de la entrega. Si la otra parte acepta y el trabajo ya estaba pagado, se devuelve al cliente el precio del servicio y Diime conserva los gastos de servicio del cliente cobrados al pagar. Si no se había pagado, no se mueve dinero.")}</li>
            <li>
              {t("Si la cancelación se rechaza, se abre automáticamente una")}{" "}
              <span className="font-medium text-foreground">{t("disputa")}</span> {" "}{t("que resuelve el equipo de Diime conforme a estos términos.")}{" "}
              <span className="font-medium text-foreground">{t("En caso de duda, se resolverá a favor del cliente.")}</span>
            </li>
            <li>
              {t("Si hay una disputa, el reembolso y el pago al profesional dependen de su resolución. Los pagos tardíos que no activan la contratación se devuelven íntegramente.")}</li>
            <li>
              {t("La conversación y los archivos intercambiados en Diime forman parte de la documentación del encargo y podrán utilizarse como prueba en caso de disputa.")}</li>
            <li>
              {t("La resolución de disputas por parte de Diime es una mediación privada entre las partes y no impide ni sustituye cualquier otra acción legal que cada parte pueda emprender por su cuenta.")}</li>
          </ul>
        </section>}

        <p className="text-xs text-muted-foreground border-t pt-4">
          {canceladoSinPago
            ? t("El precio acordado se muestra como referencia. No se ha cobrado al cliente ni hay importes pendientes de pago o de transferencia.")
            : contratado
            ? t("Justificante generado automáticamente por Diime (diime.es) como plataforma intermediaria del pago protegido. Recoge el servicio contratado, los importes, los términos, el reembolso y la liquidación cuando corresponden. La transferencia al profesional se ejecuta tras la confirmación o resolución.")
            : t("Documento informativo generado por Diime (diime.es). Recoge la propuesta aceptada, los importes previstos y sus términos, pero la contratación queda pendiente hasta que el cliente complete el pago protegido.")}
        </p>
      </div>
    </div>
  )
}
