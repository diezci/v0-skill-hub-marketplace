"use client"

import Link from "next/link"
import { ErrorCargaSolicitudes, InicioMisSolicitudes } from "@/components/avisos-mis-solicitudes"
import { EnlaceJustificante } from "@/components/enlace-justificante"
import { HitosSolicitud, TarjetaTrabajoHitos } from "@/components/hitos/resumen-plan-hitos"
import { PlanHitosEditor } from "@/components/hitos/plan-hitos-editor"
import { presupuestoHitosEnCentimos, validarFechasHitos, validarPresupuestoHitos, type HitoBorrador } from "@/lib/hitos"
import { solicitarReautenticacion } from "@/lib/auth-redirect"

import { calendarContractDate } from "@/lib/calendar-work-dates"

import { IdentidadEmpresa } from "@/components/identidad-empresa"
import { useT, useIdioma } from "@/components/idioma-provider"
import { localeDe } from "@/lib/i18n"

import { useState, useEffect, useRef, useTransition, Suspense } from "react"
import { useNotificacionesSeccion } from "@/hooks/use-notificaciones-seccion"
import { useDestinoNotificacion } from "@/hooks/use-destino-notificacion"
import { AvisosTarjeta } from "@/components/avisos-tarjeta"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { formatearPrecioEuros, formatearRangoPresupuesto } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import { Progress } from "@/components/ui/progress"
import { Textarea } from "@/components/ui/textarea"
import { Input } from "@/components/ui/input"
import { Slider } from "@/components/ui/slider"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import {
  Clock, CheckCircle2, XCircle, Loader2, Calendar, MapPin, Euro, MessageSquare, FileText,
  CreditCard, AlertCircle, Send, Check, Star, ChevronRight, ArrowRight, Package,
  Banknote, ShieldCheck, Timer, TrendingUp, User, Building, Eye, Pencil, Trash2, Scale
} from "lucide-react"
import { obtenerSolicitudesPorUsuario, actualizarSolicitud, eliminarSolicitud, crearSolicitud } from "@/app/actions/solicitudes"
import { aceptarOferta, rechazarOferta } from "@/app/actions/ofertas"
import { crearConversacion } from "@/app/actions/messages"
import { rechazarEntrega, obtenerMisDisputas } from "@/app/actions/disputes"
import { obtenerMisTrabajos, actualizarProgresoTrabajo, marcarTrabajoEntregado, confirmarTrabajoCompletado } from "@/app/actions/trabajos"
import { crearResena } from "@/app/actions/reviews"
import { AbrirDisputaDialog } from "@/components/abrir-disputa-dialog"
import MisDisputas from "@/components/mis-disputas"
import { EntregaAdjuntos } from "@/components/entrega-adjuntos"
import { AdjuntosLista } from "@/components/adjuntos-lista"
import { AvisoLiquidacionPago } from "@/components/aviso-liquidacion-pago"
import { AvisoRevisionEntrega } from "@/components/aviso-revision-entrega"
import { CancelacionTrabajo } from "@/components/cancelacion-trabajo"
import { EnlacePerfil } from "@/components/enlace-perfil"
import { PlazoNecesidad } from "@/components/plazo-necesidad"
import { SelectCategoriaJerarquico } from "@/components/select-categoria-jerarquico"
import { calcularTotalCliente, PLATFORM_CONFIG } from "@/lib/comisiones"
import { fechaHoyEnEspana, OPCION_FECHA_EXACTA, urgenciaParaFecha, URGENCIAS } from "@/lib/urgencias"
import { useToast } from "@/hooks/use-toast"
import { useRouter } from "next/navigation"
import { createClient } from "@/lib/supabase/client"
import { isAuthRetryableFetchError } from "@supabase/supabase-js"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"

// Tarjeta-resumen clicable: hover y anillo cuando su pestaña está activa.
const cnCard = (base: string, activa: boolean) =>
  `${base} w-full transition hover:shadow-md ${activa ? "ring-2 ring-primary/50" : ""}`

export default function MisSolicitudes() {
  return <Suspense fallback={<div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin" /></div>}><MisSolicitudesContenido /></Suspense>
}

function EntregaSolicitud({ trabajo, className = "" }: {
  trabajo?: {
    modalidad_pago?: string
    mensaje_entrega?: string | null
    archivos_entrega?: string[] | null
  } | null
  className?: string
}) {
  const t = useT()
  if (!trabajo || trabajo.modalidad_pago === "hitos") return null
  // La RPC guarda este texto de estado si el profesional no escribió nada.
  // No debe aparecer como un mensaje suyo tras cerrar el contrato.
  const mensaje = trabajo.mensaje_entrega === "El trabajo ha sido entregado y está pendiente de confirmación del cliente."
    ? null : trabajo.mensaje_entrega
  const archivos = trabajo.archivos_entrega ?? []
  if (!mensaje && !archivos.length) return null
  return (
    <div className={`min-w-0 space-y-2 ${className}`}>
      {mensaje && <p className="whitespace-pre-wrap break-words text-sm">{mensaje}</p>}
      {archivos.length > 0 && <>
        <p className="text-sm font-medium">{t("Archivos de la entrega")}</p>
        <AdjuntosLista archivos={archivos} />
      </>}
    </div>
  )
}

function MisSolicitudesContenido() {
  const t = useT()
  const { idioma } = useIdioma()

  const { paraEntidad, marcarLeidas } = useNotificacionesSeccion("/mis-solicitudes")
  const [activeTab, setActiveTab] = useState("solicitudes")
  // Lo reporta <MisDisputas onCount>. null = aún cargando, para no enseñar un 0
  // que luego cambie.
  const [disputasCount, setDisputasCount] = useState<number | null>(null)
  const [solicitudes, setSolicitudes] = useState<any[]>([])
  const [trabajos, setTrabajos] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [errorCarga, setErrorCarga] = useState(false)
  const [comprobandoSesion, comprobarSesion] = useTransition()
  const [reintentoCarga, setReintentoCarga] = useState(0)
  const [selectedSolicitud, setSelectedSolicitud] = useState<any>(null)
  const [selectedTrabajo, setSelectedTrabajo] = useState<any>(null)
  const [showConfirmDialog, setShowConfirmDialog] = useState(false)
  const [showRejectDialog, setShowRejectDialog] = useState(false)
  const [showReviewDialog, setShowReviewDialog] = useState(false)
  const [reviewRating, setReviewRating] = useState(5)
  const [reviewComentario, setReviewComentario] = useState("")
  const [reviewHover, setReviewHover] = useState(0)
  const [rejectReason, setRejectReason] = useState("")
  const [rejectFiles, setRejectFiles] = useState<string[]>([])
  const [uploadingRejectFiles, setUploadingRejectFiles] = useState(false)
  const [actionLoading, setActionLoading] = useState(false)
  const [errorConfirmacion, setErrorConfirmacion] = useState<string | null>(null)
  const [editSolicitud, setEditSolicitud] = useState<any>(null)
  const [editForm, setEditForm] = useState({
    categoria: "",
    titulo: "",
    descripcion: "",
    ubicacion: "",
    presupuesto_min: "",
    presupuesto_max: "",
    hitos: [] as HitoBorrador[],
    urgencia: "media",
    fecha_necesaria: "",
  })
  const [deleteSolicitud, setDeleteSolicitud] = useState<any>(null)
  const [rejectOfertaTarget, setRejectOfertaTarget] = useState<any>(null)
  // Confirmación al aceptar una oferta: informa de los gastos de servicio
  // de Diime antes de continuar al pago.
  const [acceptOfertaTarget, setAcceptOfertaTarget] = useState<{ oferta: any; solicitud: any } | null>(null)
  const acceptOfertaTrigger = useRef<HTMLButtonElement | null>(null)
  const { toast } = useToast()
  const router = useRouter()

  const refrescarSolicitudes = async () => {
    window.dispatchEvent(new CustomEvent("diime:notification"))
    // Las cancelaciones modifican el trabajo, no solo la demanda. Refrescar
    // ambas colecciones hace visibles al instante los motivos y adjuntos sin
    // esperar al sondeo periódico de 15 segundos.
    const [result, trabajosResult] = await Promise.all([
      obtenerSolicitudesPorUsuario(),
      obtenerMisTrabajos(),
    ])
    if (result.data) setSolicitudes(result.data)
    if (trabajosResult.data) setTrabajos(trabajosResult.data)
  }

  const abrirEditar = (solicitud: any) => {
    setEditForm({
      categoria: solicitud.categoria?.nombre || "",
      titulo: solicitud.titulo || "",
      descripcion: solicitud.descripcion || "",
      ubicacion: solicitud.ubicacion || "",
      presupuesto_min: solicitud.presupuesto_min?.toString() || "",
      presupuesto_max: solicitud.presupuesto_max?.toString() || "",
      hitos: solicitud.hitos_sugeridos ?? [],
      urgencia: solicitud.fecha_necesaria ? OPCION_FECHA_EXACTA : solicitud.urgencia || "media",
      fecha_necesaria: solicitud.fecha_necesaria || "",
    })
    setEditSolicitud({ ...solicitud, envioCopia: crypto.randomUUID() })
  }

  const editaPorHitos = editSolicitud?.modalidad_pago === "hitos"
  const maximoEdicion = editForm.presupuesto_max === "" ? null : Number(editForm.presupuesto_max)
  const totalEdicion = presupuestoHitosEnCentimos(editForm.presupuesto_max)
  const cambiaReparto = editaPorHitos && (
    editSolicitud.historial_pagado ||
    maximoEdicion !== (editSolicitud.presupuesto_max == null ? null : Number(editSolicitud.presupuesto_max)) ||
    JSON.stringify(editForm.hitos) !== JSON.stringify(editSolicitud.hitos_sugeridos ?? [])
  )
  const fechaFinalEdicion = editForm.urgencia === OPCION_FECHA_EXACTA ? editForm.fecha_necesaria || null : null
  const cambiaFechaFinal = editaPorHitos && fechaFinalEdicion !== (editSolicitud.fecha_necesaria ?? null)
  const errorReparto = cambiaReparto
    ? validarPresupuestoHitos(editForm.hitos, totalEdicion, fechaFinalEdicion)
    : cambiaFechaFinal ? validarFechasHitos(editForm.hitos, fechaFinalEdicion) : null

  const handleGuardarEdicion = async () => {
    if (!editSolicitud) return
    if (errorReparto) return
    if (!editForm.categoria || !editForm.titulo.trim() || editForm.descripcion.trim().length < 10) {
      toast({ title: t("Faltan datos"), description: t("Selecciona una categoría y añade un título y una descripción (mín. 10 caracteres)."), variant: "destructive" })
      return
    }
    if (
      editForm.urgencia === OPCION_FECHA_EXACTA &&
      (!editForm.fecha_necesaria || editForm.fecha_necesaria < fechaHoyEnEspana())
    ) {
      toast({
        title: t("Fecha no válida"),
        description: t("Selecciona una fecha que no esté en el pasado."),
        variant: "destructive",
      })
      return
    }
    const fechaNecesaria = fechaFinalEdicion
    setActionLoading(true)
    const campos = {
      categoria_id: editForm.categoria,
      titulo: editForm.titulo,
      descripcion: editForm.descripcion,
      ubicacion: editForm.ubicacion,
      // null, no undefined: dejar el campo vacío significa "quítalo", y con
      // undefined la cifra vieja se quedaba puesta.
      presupuesto_min: editaPorHitos
        ? (cambiaReparto ? null : undefined)
        : (editForm.presupuesto_min ? Number.parseFloat(editForm.presupuesto_min) : null),
      presupuesto_max: !editaPorHitos || cambiaReparto ? maximoEdicion : undefined,
      ...(cambiaReparto && { hitos_sugeridos: editForm.hitos }),
      urgencia: fechaNecesaria ? urgenciaParaFecha(fechaNecesaria) : editForm.urgencia,
      fecha_necesaria: fechaNecesaria,
    }
    const result = editSolicitud.historial_pagado
      ? await crearSolicitud({ ...campos, empresa_id: editSolicitud.empresa_id, idempotency_key: editSolicitud.envioCopia,
          modalidad_pago: editSolicitud.modalidad_pago ?? "unico",
          presupuesto_min: campos.presupuesto_min ?? undefined, presupuesto_max: campos.presupuesto_max ?? undefined,
          fecha_necesaria: campos.fecha_necesaria ?? undefined, archivos_adjuntos: editSolicitud.archivos || [] })
      : await actualizarSolicitud(editSolicitud.id, campos)
    if (result.error) {
      toast({ title: t("Error"), description: t(result.error), variant: "destructive" })
    } else {
      toast({ title: t(editSolicitud.historial_pagado ? "Copia publicada" : "Demanda actualizada"), description: t("Los cambios se han guardado.") })
      setEditSolicitud(null)
      await refrescarSolicitudes()
    }
    setActionLoading(false)
  }

  const handleContactar = async (otroUsuarioId: string, solicitudId?: string, trabajoId?: string, ofertaId?: string) => {
    if (!otroUsuarioId) {
      toast({ title: t("No disponible"), description: t("No se pudo identificar al destinatario."), variant: "destructive" })
      return
    }
    toast({ title: t("Abriendo chat..."), description: t("Preparando la conversación.") })
    const result = await crearConversacion({ otroUsuarioId, solicitudId, trabajoId, ofertaId })
    if (result.error) {
      toast({ title: t("Error"), description: t(result.error), variant: "destructive" })
    } else {
      router.push(result.data?.id ? `/mensajes?c=${result.data.id}` : "/mensajes")
    }
  }

  const handleBorrar = async () => {
    if (!deleteSolicitud) return
    setActionLoading(true)
    const result = await eliminarSolicitud(deleteSolicitud.id)
    if (result.error) {
      toast({ title: t("Error"), description: t(result.error), variant: "destructive" })
    } else {
      toast({ title: t("Demanda borrada"), description: t("La demanda se ha eliminado.") })
      setDeleteSolicitud(null)
      await refrescarSolicitudes()
    }
    setActionLoading(false)
  }

  useEffect(() => {
    let vigente = true
    let enCurso = false
    async function cargarDatos(inicial: boolean) {
      if (enCurso) return
      enCurso = true
      if (inicial) setLoading(true)
      try {
        const [solicitudesResult, trabajosResult, disputasResult] = await Promise.all([
          obtenerSolicitudesPorUsuario(),
          obtenerMisTrabajos(),
          obtenerMisDisputas(),
        ])
        if (!vigente) return
        if (solicitudesResult.error || trabajosResult.error || disputasResult.error) {
          // Si la sesión ha caducado durante el sondeo, la página vuelve a
          // distinguir la falta de sesión de un fallo temporal de conexión.
          if ([solicitudesResult, trabajosResult, disputasResult].some(r => r.codigo === "NO_AUTENTICADO")) {
            comprobarSesion(() => router.refresh())
          }
          throw new Error("Lectura incompleta")
        }
        setDisputasCount((disputasResult.data || []).filter((d: any) => d.soy_cliente && d.estado === "abierta").length)
        setSolicitudes(solicitudesResult.data || [])
        setTrabajos(trabajosResult.data || [])
        setErrorCarga(false)
      } catch {
        // No sustituir datos conocidos por un listado vacío cuando falla la red.
        if (vigente) setErrorCarga(true)
      } finally {
        enCurso = false
        if (vigente && inicial) setLoading(false)
      }
    }
    void cargarDatos(true)
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void cargarDatos(false)
    }, 15000)
    return () => { vigente = false; clearInterval(id) }
  }, [reintentoCarga, router])

  const handleAceptarOferta = async (oferta: any, solicitud: any) => {
    toast({
      title: t("Procesando..."),
      description: t("Creando el trabajo y preparando el pago seguro"),
    })

    // Crear el trabajo a partir de la oferta y redirigir a la pasarela de pago escrow.
    const result = await aceptarOferta(oferta.id, oferta.plan_version)

    if (result.error || !result.data?.id) {
      toast({
        title: t("No se pudo aceptar la oferta"),
        description: t(result.error || "Inténtalo de nuevo."),
        variant: "destructive",
      })
      return
    }

    router.push(oferta.modalidad_pago === "hitos" ? `/trabajos/${result.data.id}/hitos` : `/pago/${result.data.id}`)
  }

  const handleRechazarOferta = async () => {
    if (!rejectOfertaTarget) return
    setActionLoading(true)
    const result = await rechazarOferta(rejectOfertaTarget.id)
    if (result.error) {
      toast({ title: t("Error"), description: t(result.error), variant: "destructive" })
    } else {
      toast({ title: t("Oferta rechazada"), description: t("El profesional ha sido notificado.") })
      setRejectOfertaTarget(null)
      await refrescarSolicitudes()
    }
    setActionLoading(false)
  }

  const handleConfirmarTrabajo = async (trabajo: any) => {
    setActionLoading(true)
    setErrorConfirmacion(null)
    try {
      const { data: { user }, error } = await createClient().auth.getUser()
      if (error && isAuthRetryableFetchError(error)) throw error
      if (error || !user) {
        solicitarReautenticacion(`/mis-solicitudes?solicitud=${trabajo.solicitud_id}`)
        return
      }
      const result = await confirmarTrabajoCompletado(trabajo.id)
      if (result.error) {
        setErrorConfirmacion("No se pudo completar la liquidación. El trabajo sigue abierto y no tienes que volver a pagar.")
        // La operación puede haberse fijado antes del error externo. Recargar
        // conserva su estado y ofrece continuar el mismo pago tras corregirlo.
        await refrescarSolicitudes()
        return
      }
      toast({ title: t("Trabajo confirmado"), description: t("El pago ha sido liberado al profesional.") })
      setShowConfirmDialog(false)
      await refrescarSolicitudes()
      setShowReviewDialog(true)
    } catch {
      setErrorConfirmacion("No se pudo comprobar la liquidación. Actualiza la página antes de continuar; no vuelvas a pagar.")
    } finally {
      setActionLoading(false)
    }
  }

  const handleRechazarTrabajo = async (trabajo: any) => {
    if (!trabajo || actionLoading || uploadingRejectFiles) return
    if (!rejectReason.trim()) {
      toast({ title: t("Error"), description: t("Por favor, indica el motivo del rechazo."), variant: "destructive" })
      return
    }
    setActionLoading(true)
    try {
      // El rechazo abre una disputa con sus evidencias; el pago sigue retenido.
      const result = await rechazarEntrega(trabajo.id, rejectReason, rejectFiles)
      if (result.error) {
        toast({ title: t("Error"), description: t(result.error), variant: "destructive" })
        return
      }
      toast({
        title: t("Entrega rechazada · disputa abierta"),
        description: t("La transferencia queda bloqueada. El equipo de Diime revisará las pruebas y los términos acordados para decidir."),
      })
      setShowRejectDialog(false)
      setSelectedTrabajo(null)
      setRejectReason("")
      setRejectFiles([])
      await refrescarSolicitudes()
    } catch {
      toast({ title: t("Error"), description: t("No se pudo rechazar la entrega. Vuelve a intentarlo."), variant: "destructive" })
    } finally {
      setActionLoading(false)
    }
  }

  const handleSubmitReview = async () => {
    if (!selectedTrabajo || actionLoading) return
    setActionLoading(true)

    let result: Awaited<ReturnType<typeof crearResena>>
    try {
      result = await crearResena({
        trabajo_id: selectedTrabajo.id,
        profesional_id: selectedTrabajo.profesional_id,
        rating: reviewRating,
        comentario: reviewComentario,
      })
    } catch {
      toast({
        title: t("Error"),
        description: t("Inténtalo de nuevo en unos segundos."),
        variant: "destructive",
      })
      return
    } finally {
      setActionLoading(false)
    }

    if (result.error) {
      toast({
        title: t("Error"),
        description: t(result.error),
        variant: "destructive",
      })
      return
    }

    toast({
      title: t("Valoración enviada"),
      description: t("Gracias por tu valoración. Ayuda a otros clientes a elegir mejor."),
    })
    setTrabajos((actuales) => actuales.map((trabajo) =>
      trabajo.id === selectedTrabajo.id ? { ...trabajo, review_cliente_id: result.data.id } : trabajo,
    ))
    setShowReviewDialog(false)
    setSelectedTrabajo(null)
    setReviewRating(5)
    setReviewComentario("")

    // A failed refresh must not turn a persisted review into an apparent failure.
    const [solicitudesResult, trabajosResult] = await Promise.allSettled([
      obtenerSolicitudesPorUsuario(),
      obtenerMisTrabajos(),
    ])
    if (solicitudesResult.status === "fulfilled" && solicitudesResult.value.data) {
      setSolicitudes(solicitudesResult.value.data)
    }
    if (trabajosResult.status === "fulfilled" && trabajosResult.value.data) {
      setTrabajos(trabajosResult.value.data)
    }
  }

  const calcularDiasRestantes = (fechaFin: string) => {
    const hoy = new Date()
    const fin = new Date(fechaFin)
    const diff = Math.ceil((fin.getTime() - hoy.getTime()) / (1000 * 60 * 60 * 24))
    return diff
  }

  const formatearFecha = (fecha: string) => {
    return new Date(fecha).toLocaleDateString(localeDe(idioma), {
      day: "numeric",
      month: "short",
      year: "numeric"
    })
  }

  // DB statuses: "abierta" | "en_progreso" | "completada" | "cerrada"
  const solicitudesPendientes = solicitudes.filter(
    (s) => s.estado === "abierta" || s.estado === "pendiente",
  )
  // Entregados y a la espera de que el cliente confirme: pestaña propia.
  const solicitudesPorConfirmar = solicitudes.filter((s) => s.trabajo?.estado === "entregado")
  // Un trabajo en disputa vive solo en la pestaña Disputas (mismo criterio que
  // en Gestión de Proyectos): duplicarlo en En Progreso confundía.
  const solicitudesEnProgreso = solicitudes.filter(
    (s) =>
      (s.estado === "en_progreso" || s.estado === "en-progreso") &&
      s.trabajo?.estado !== "entregado" &&
      s.trabajo?.estado !== "en_disputa",
  )
  const solicitudesPropias = new Set(solicitudes.map((solicitud) => solicitud.id))
  const contratosCancelados = trabajos.filter((trabajo) => trabajo.estado === "cancelado" && solicitudesPropias.has(trabajo.solicitud_id))
  const solicitudesCompletadas = solicitudes.filter(
    (s) => s.estado === "completado" || s.estado === "completada" || s.estado === "cerrada",
  )

  useDestinoNotificacion({
    cargando: loading,
    seleccionar: setActiveTab,
    resolver: (params) => {
      const cancelado = contratosCancelados.find((trabajo) => trabajo.id === params.get("trabajo"))
      if (cancelado) return { id: `trabajo-${cancelado.id}`, tab: "historial" }
      const solicitud = solicitudes.find((item) =>
        (params.get("solicitud") && item.id === params.get("solicitud")) ||
        (params.get("trabajo") && item.trabajo?.id === params.get("trabajo")) ||
        (params.get("oferta") && item.ofertas?.some((oferta: any) => oferta.id === params.get("oferta"))),
      )
      const esDisputa = params.get("aspecto")?.includes("disputa") || params.get("aspecto") === "trabajo_rechazado"
      if (!solicitud) return esDisputa ? { id: "disputas-cliente", tab: "disputas" } : null
      const estado = solicitud.trabajo?.estado
      const tab = esDisputa || estado === "en_disputa" ? "disputas"
        : estado === "entregado" ? "por-confirmar"
        : ["completado", "completada", "cerrada"].includes(solicitud.estado) ? "historial"
        : ["en_progreso", "en-progreso"].includes(solicitud.estado) ? "en-progreso" : "solicitudes"
      return { id: tab === "disputas" ? "disputas-cliente" : `solicitud-${solicitud.id}`, tab }
    },
  })
  const avisosSolicitud = (solicitud: any) => paraEntidad({ solicitudId: solicitud.id, trabajoId: solicitud.trabajo?.id })
  const estiloAviso = (solicitud: any) => avisosSolicitud(solicitud).length ? "ring-2 ring-primary/50 border-primary/40" : ""

  if (loading || comprobandoSesion) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    )
  }

  if (errorCarga) {
    return <ErrorCargaSolicitudes reintentar={() => setReintentoCarga((n) => n + 1)} />
  }

  if (solicitudes.length === 0 && disputasCount === 0 && activeTab !== "disputas") {
    return <InicioMisSolicitudes />
  }

  return (
    <div className="space-y-6">
      <p className="text-muted-foreground">
        {t("Gestiona las solicitudes de servicios que has publicado. Revisa las ofertas recibidas, el estado de cada solicitud y el progreso de los trabajos contratados.")}
      </p>
      {/* Estas tarjetas SON la navegación: cada una salta a su pestaña. Antes
          había además una barra de pestañas debajo con exactamente los mismos
          cinco destinos, que solo duplicaba esto. */}
      <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-5 gap-4">
        <button type="button" className="text-left" onClick={() => setActiveTab("solicitudes")}>
        <Card
          className={cnCard(
            "bg-gradient-to-br from-amber-500/10 to-amber-600/5 border-amber-500/20",
            activeTab === "solicitudes",
          )}
        >
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">{t("Abiertas")}</p>
                <p className="text-3xl font-bold">{solicitudesPendientes.length}</p>
                <p className="text-xs text-muted-foreground">{t("esperando ofertas")}</p>
              </div>
              <div className="h-12 w-12 rounded-full bg-amber-500/20 flex items-center justify-center">
                <FileText className="h-6 w-6 text-amber-500" />
              </div>
            </div>
          </CardContent>
        </Card>
        </button>

        <button type="button" className="text-left" onClick={() => setActiveTab("en-progreso")}>
        <Card
          className={cnCard(
            "bg-gradient-to-br from-blue-500/10 to-blue-600/5 border-blue-500/20",
            activeTab === "en-progreso",
          )}
        >
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">{t("En Progreso")}</p>
                <p className="text-3xl font-bold">{solicitudesEnProgreso.length}</p>
                <p className="text-xs text-muted-foreground">{t("trabajos en curso")}</p>
              </div>
              <div className="h-12 w-12 rounded-full bg-blue-500/20 flex items-center justify-center">
                <TrendingUp className="h-6 w-6 text-blue-500" />
              </div>
            </div>
          </CardContent>
        </Card>
        </button>

        <button type="button" className="text-left" onClick={() => setActiveTab("por-confirmar")}>
        <Card
          className={cnCard(
            "bg-gradient-to-br from-purple-500/10 to-purple-600/5 border-purple-500/20",
            activeTab === "por-confirmar",
          )}
        >
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">{t("Por Confirmar")}</p>
                <p className="text-3xl font-bold">{solicitudesPorConfirmar.length}</p>
                <p className="text-xs text-muted-foreground">
                  {solicitudesPorConfirmar.length === 1 ? t("entrega por revisar") : t("entregas por revisar")}
                </p>
              </div>
              <div className="h-12 w-12 rounded-full bg-purple-500/20 flex items-center justify-center">
                <Package className="h-6 w-6 text-purple-500" />
              </div>
            </div>
          </CardContent>
        </Card>
        </button>

        <button type="button" className="text-left" onClick={() => setActiveTab("historial")}>
        <Card
          className={cnCard(
            "bg-gradient-to-br from-emerald-500/10 to-emerald-600/5 border-emerald-500/20",
            activeTab === "historial",
          )}
        >
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">{t("Historial")}</p>
                <p className="text-3xl font-bold">{solicitudesCompletadas.length + contratosCancelados.length}</p>
                <p className="text-xs text-muted-foreground">
                  {t("Completados y cancelados")}
                </p>
              </div>
              <div className="h-12 w-12 rounded-full bg-emerald-500/20 flex items-center justify-center">
                <CheckCircle2 className="h-6 w-6 text-emerald-500" />
              </div>
            </div>
          </CardContent>
        </Card>
        </button>

        {/* Disputas: sin esta tarjeta no habría forma cómoda de llegar a las
            disputas de mis solicitudes, que es justo lo que se quiere mirar
            rápido cuando hay una abierta. */}
        <button type="button" className="text-left" onClick={() => setActiveTab("disputas")}>
        <Card
          className={cnCard(
            "bg-gradient-to-br from-rose-500/10 to-rose-600/5 border-rose-500/20",
            activeTab === "disputas",
          )}
        >
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">{t("Disputas")}</p>
                <p className="text-3xl font-bold">{disputasCount ?? "—"}</p>
                <p className="text-xs text-muted-foreground">{t("en curso")}</p>
              </div>
              <div className="h-12 w-12 rounded-full bg-rose-500/20 flex items-center justify-center">
                <Scale className="h-6 w-6 text-rose-500" />
              </div>
            </div>
          </CardContent>
        </Card>
        </button>
      </div>

      {/* Main Content */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full min-w-0 max-w-full space-y-6">
        {/* Solicitudes Tab */}
        <TabsContent value="solicitudes" className="space-y-4">
          {solicitudesPendientes.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-12">
                <FileText className="h-12 w-12 text-muted-foreground mb-4" />
                <p className="text-lg font-medium">{t("No tienes solicitudes abiertas")}</p>
                <Button asChild className="mt-4">
                  <Link href="/#publicar-demanda">{t("Crear Solicitud")}</Link>
                </Button>
              </CardContent>
            </Card>
          ) : (
            solicitudesPendientes.map((solicitud) => {
              // Solo mostramos ofertas pendientes de respuesta: las rechazadas
              // desaparecen de la vista y las aceptadas pasan a "En Progreso".
              // (mismo criterio que usa mis-ofertas.tsx del lado profesional)
              const ofertasPendientes = (solicitud.ofertas || []).filter(
                (o: any) => !["aceptada", "rechazada", "retirada"].includes(o.estado),
              )
              const terminosBloqueados =
                solicitud.trabajo && solicitud.trabajo.estado !== "cancelado"
              return (
              <Card key={solicitud.id} id={`solicitud-${solicitud.id}`} tabIndex={-1} className={`scroll-mt-24 overflow-hidden ${estiloAviso(solicitud)}`}>
                <CardHeader className="pb-3">
                  <div className="flex flex-col items-start justify-between gap-3 sm:flex-row">
                    <div className="space-y-1">
                      <CardTitle className="text-xl">{solicitud.titulo}</CardTitle>
                      <IdentidadEmpresa empresa={solicitud.empresa} />
                      <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
                        <span className="flex items-center gap-1">
                          <Calendar className="h-4 w-4" />{t("Publicada el")}{" "}{formatearFecha(solicitud.created_at)}
                        </span>
                        <span className="flex items-center gap-1">
                          <MapPin className="h-4 w-4" />
                          {solicitud.ubicacion}
                        </span>
                        <PlazoNecesidad valor={solicitud.urgencia} fecha={solicitud.fecha_necesaria} />
                      </div>
                    </div>
                    <div className="text-left sm:text-right">
                      <Badge variant="secondary" className="mb-1">
                        {t(solicitud.categoria?.nombre || "")}
                      </Badge>
                      <p className="text-lg font-semibold text-primary">
                        {formatearRangoPresupuesto(solicitud.presupuesto_min, solicitud.presupuesto_max, idioma)}
                      </p>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="pt-0">
                  <AvisosTarjeta avisos={avisosSolicitud(solicitud)} onMarcarLeidas={marcarLeidas} />
                  {/* Oferta aceptada con el pago sin completar (p. ej. abandonó la
                      pasarela): la demanda sigue abierta y desde aquí se retoma el
                      pago. Hasta pagar, nada se consuma. */}
                  {solicitud.trabajo?.estado === "pendiente_pago" && (
                    <div className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
                      <div className="flex items-start gap-3">
                        <CreditCard className="h-5 w-5 text-amber-600 mt-0.5 shrink-0" />
                        <div>
                          <p className="font-semibold text-amber-700 dark:text-amber-400">{t("Has aceptado la oferta de")}{" "}{solicitud.trabajo?.profesional?.nombre || t("un profesional")}
                            {" — "}{t("falta completar el pago")}</p>
                          <p className="text-sm text-muted-foreground">{t("La contratación no se cierra hasta que completes el pago protegido. Mientras tanto, las demás ofertas siguen disponibles.")}</p>
                        </div>
                      </div>
                      <Button
                        className="bg-emerald-600 hover:bg-emerald-700 shrink-0"
                        onClick={() => router.push(solicitud.trabajo.modalidad_pago === "hitos" ? `/trabajos/${solicitud.trabajo.id}/hitos` : `/pago/${solicitud.trabajo.id}`)}
                      >
                        <CreditCard className="h-4 w-4 mr-2" />{t("Pagar ahora")}</Button>
                    </div>
                  )}

                  {/* Cancelación de mutuo acuerdo con el trabajo aún sin pagar.
                      Estas demandas siguen en estado "abierta", así que viven en
                      ESTA pestaña y no en "En Progreso": sin esto, el cliente
                      recibía el aviso de cancelación y no tenía dónde aceptarla
                      ni rechazarla. */}
                  {solicitud.trabajo?.estado === "pendiente_pago" && solicitud.trabajo.modalidad_pago !== "hitos" && (
                    <div className="mb-4">
                      <CancelacionTrabajo trabajo={solicitud.trabajo} onChange={refrescarSolicitudes} />
                    </div>
                  )}

                  <p className="text-sm text-muted-foreground mb-4">{solicitud.descripcion}</p>
                  <HitosSolicitud solicitud={solicitud} className="mb-4" />

                  {/* Archivos que el cliente adjuntó al publicar la demanda */}
                  {Array.isArray(solicitud.archivos) && solicitud.archivos.length > 0 && (
                    <div className="mb-4">
                      <p className="text-xs font-medium text-muted-foreground mb-1.5 flex items-center gap-1">
                        <FileText className="h-3.5 w-3.5" />{" "}{t("Archivos adjuntos (")}{solicitud.archivos.length})
                      </p>
                      <AdjuntosLista archivos={solicitud.archivos} />
                    </div>
                  )}

                  {terminosBloqueados ? (
                    <p className="mb-4 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-muted-foreground">{t("Los datos de la demanda quedan bloqueados mientras haya una oferta aceptada o un trabajo activo.")}</p>
                  ) : solicitud.historial_pagado ? (
                    <div className="mb-4 space-y-2">
                      <p className="text-sm text-muted-foreground">{t("Esta demanda conserva un contrato pagado. Sus términos no se pueden editar ni borrar; puedes publicar una copia con nuevas condiciones.")}</p>
                      <Button variant="outline" size="sm" onClick={() => abrirEditar(solicitud)}>{t("Publicar una copia")}</Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 mb-4">
                      <Button variant="outline" size="sm" className="bg-transparent" onClick={() => abrirEditar(solicitud)}>
                        <Pencil className="h-4 w-4 mr-1.5" />{t("Editar")}</Button>
                      {solicitud.trabajo ? (
                        <p className="text-sm text-muted-foreground">{t("La demanda forma parte de un historial contractual y debe conservarse")}</p>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          className="bg-transparent text-destructive border-destructive/40 hover:bg-destructive/10"
                          onClick={() => setDeleteSolicitud(solicitud)}
                        >
                          <Trash2 className="h-4 w-4 mr-1.5" />{t("Borrar")}</Button>
                      )}
                    </div>
                  )}

                  {/* Ofertas recibidas */}
                  {ofertasPendientes.length > 0 ? (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="font-semibold flex items-center gap-2">
                          <MessageSquare className="h-4 w-4" />
                          {t(ofertasPendientes.length === 1 ? "{count} oferta recibida" : "{count} ofertas recibidas", { count: ofertasPendientes.length })}
                        </h4>
                      </div>

                      <div className="grid gap-3">
                        {ofertasPendientes.map((oferta: any) => (
                          <Card key={oferta.id} id={`oferta-${oferta.id}`} className={`bg-muted/50 ${paraEntidad({ ofertaId: oferta.id }).length ? "ring-2 ring-primary/50" : ""}`}>
                            <CardContent className="p-4">
                              <div className="flex items-start gap-4">
                                <Avatar className="h-12 w-12">
                                  <AvatarImage src={oferta.profesional?.profiles?.foto_perfil || "/placeholder.svg"} />
                                  <AvatarFallback>
                                    {oferta.profesional?.profiles?.nombre?.[0]}{oferta.profesional?.profiles?.apellido?.[0]}
                                  </AvatarFallback>
                                </Avatar>
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-start justify-between gap-2">
                                    <div>
                                      <IdentidadEmpresa empresa={oferta.empresa} />
                                      <p className="font-semibold">
                                        <EnlacePerfil usuarioId={oferta.profesional_id}>
                                          {oferta.profesional?.profiles?.nombre} {oferta.profesional?.profiles?.apellido}
                                        </EnlacePerfil>
                                      </p>
                                      <div className="flex items-center gap-2 text-sm text-muted-foreground">
                                        {oferta.profesional?.rating_promedio != null && (
                                          <span className="flex items-center gap-1">
                                            <Star className="h-3.5 w-3.5 fill-amber-500 text-amber-500" />
                                            {Number(oferta.profesional.rating_promedio).toLocaleString(localeDe(idioma), { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
                                          </span>
                                        )}
                                        {oferta.profesional?.titulo && <span>{oferta.profesional.titulo}</span>}
                                      </div>
                                    </div>
                                    <div className="text-right">
                                      <p className="text-xl font-bold text-primary">{formatearPrecioEuros(oferta.precio, idioma)}</p>
                                      <p className="text-sm text-muted-foreground">
                                        {oferta.tiempo_estimado} {t(oferta.unidad_tiempo || "días")}
                                      </p>
                                    </div>
                                  </div>
                                  <p className="text-sm mt-2 text-muted-foreground">{oferta.descripcion}</p>
                                  {oferta.oferta_origen_id && <p className="mt-2 text-xs text-muted-foreground">{t("Nueva oferta vinculada. Requiere tu aceptación independiente.")} <a className="underline" href={`#oferta-${oferta.oferta_origen_id}`}>{t("Oferta original")}</a></p>}
                                  {oferta.materiales_incluidos && (
                                    <p className="text-sm text-muted-foreground mt-1">
                                      <span className="font-medium text-foreground">{t("Materiales:")}</span>{" "}
                                      {oferta.materiales_incluidos === "si"
                                        ? t("incluidos")
                                        : oferta.materiales_incluidos === "no"
                                          ? t("no incluidos")
                                          : oferta.materiales_incluidos === "parcial"
                                            ? t("parcialmente incluidos")
                                            : oferta.materiales_incluidos}
                                    </p>
                                  )}
                                  {Array.isArray(oferta.archivos) && oferta.archivos.length > 0 && (
                                    <div className="mt-3">
                                      <p className="text-xs font-medium text-muted-foreground mb-1.5 flex items-center gap-1">
                                        <FileText className="h-3.5 w-3.5" />{" "}{t("Archivos adjuntos (")}{oferta.archivos.length})
                                      </p>
                                      <AdjuntosLista archivos={oferta.archivos} />
                                    </div>
                                  )}
                                  <div className="mt-3"><Button asChild variant="outline" size="sm"><Link href={`/ofertas/${oferta.id}/plan`}>{t(oferta.modalidad_pago === "hitos" ? "Revisar hitos y proponer cambios" : "Revisar plan de pagos")}</Link></Button></div>
                                  <div className="flex flex-wrap gap-2 mt-3">
                                    {solicitud.ofertas?.some((otra: any) => otra.oferta_origen_id === oferta.id) ? <p className="text-xs text-muted-foreground">{t("Oferta original conservada como historial. Revisa la nueva oferta vinculada.")}</p> : <>
                                    <Button
                                      size="sm"
                                      onClick={(event) => { if (oferta.modalidad_pago === "hitos" || oferta.plan_aceptado_proveedor === false) { router.push(`/ofertas/${oferta.id}/plan`); return }; acceptOfertaTrigger.current = event.currentTarget; setAcceptOfertaTarget({ oferta, solicitud }) }}
                                    >
                                      <Check className="h-4 w-4 mr-1" />{t("Aceptar Oferta")}</Button>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      className="bg-transparent text-destructive border-destructive/40 hover:bg-destructive/10"
                                      onClick={() => setRejectOfertaTarget(oferta)}
                                    >
                                      <XCircle className="h-4 w-4 mr-1" />{t("Rechazar")}</Button>
                                    </>}
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      className="bg-transparent"
                                      onClick={() => handleContactar(oferta.profesional_id, solicitud.id, undefined, oferta.id)}
                                    >
                                      <MessageSquare className="h-4 w-4 mr-1" />{t("Contactar")}</Button>
                                    <Button size="sm" variant="ghost" onClick={() => router.push(`/profesional/${oferta.profesional_id}`)}>
                                      <Eye className="h-4 w-4 mr-1" />{t("Ver Perfil")}</Button>
                                  </div>
                                </div>
                              </div>
                            </CardContent>
                          </Card>
                        ))}
                      </div>
                    </div>
                  ) : solicitud.trabajo?.estado === "pendiente_pago" ? null : (
                    // Con una oferta aceptada pendiente de pago, el banner de arriba
                    // ya lo cuenta todo: "no has recibido ofertas" sería contradictorio.
                    <div className="bg-muted/50 rounded-lg p-4 text-center">
                      <Clock className="h-8 w-8 mx-auto text-muted-foreground mb-2" />
                      <p className="text-sm text-muted-foreground">{t("Aún no has recibido ofertas. Los profesionales están revisando tu solicitud.")}</p>
                    </div>
                  )}
                </CardContent>
              </Card>
              )
            })
          )}
        </TabsContent>

        {/* Pestañas "En Progreso" y "Por Confirmar": comparten la misma tarjeta
            de proyecto, cambian la lista y el estado vacío. */}
        {(["en-progreso", "por-confirmar"] as const).map((tab) => {
          const lista = tab === "en-progreso" ? solicitudesEnProgreso : solicitudesPorConfirmar
          return (
        <TabsContent key={tab} value={tab} className="w-full min-w-0 max-w-full space-y-4">
          {lista.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-12">
                {tab === "en-progreso" ? (
                  <Loader2 className="h-12 w-12 text-muted-foreground mb-4" />
                ) : (
                  <Package className="h-12 w-12 text-muted-foreground mb-4" />
                )}
                <p className="text-lg font-medium">
                  {tab === "en-progreso"
                    ? t("No tienes proyectos en progreso")
                    : t("No tienes entregas pendientes de confirmar")}
                </p>
                <p className="text-muted-foreground text-center mt-1">
                  {tab === "en-progreso"
                    ? t("Cuando aceptes una oferta, el proyecto aparecerá aquí")
                    : t("Cuando un profesional te entregue un trabajo, aquí podrás confirmarlo y liberar el pago")}
                </p>
              </CardContent>
            </Card>
          ) : (
            lista.map((solicitud) => {
              const trabajo = solicitud.trabajo
              if (trabajo?.modalidad_pago === "hitos") return <TarjetaTrabajoHitos key={solicitud.id} id={`solicitud-${solicitud.id}`} trabajo={trabajo} titulo={solicitud.titulo} solicitud={solicitud} className={estiloAviso(solicitud)} />
              const diasRestantes = trabajo?.fecha_estimada_fin
                ? calcularDiasRestantes(trabajo.fecha_estimada_fin)
                : null
              const esEntregado = trabajo?.estado === "entregado"
              const liquidando = trabajo?.escrow?.estado === "liquidando"
              const confirmacionFijada = liquidando && trabajo?.escrow?.confirmacion_en_curso
              const pagado = ["retenido", "fondos_retenidos", "liquidando"].includes(trabajo?.escrow?.estado)

              return (
                <Card
                  key={solicitud.id}
                  id={`solicitud-${solicitud.id}`} tabIndex={-1}
                  className={`scroll-mt-24 ${estiloAviso(solicitud)} ${esEntregado ? "border-purple-500/50 bg-purple-500/5" : ""} w-full min-w-0 max-w-full overflow-hidden`}
                >
                  <CardHeader className="min-w-0 px-4 sm:px-6">
                    <div className="flex min-w-0 flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 space-y-2 sm:space-y-1">
                        <div className="flex min-w-0 flex-col items-start gap-2 sm:flex-row sm:items-center">
                          <CardTitle className="max-w-full break-words text-xl">{solicitud.titulo}</CardTitle>
                          {esEntregado && (
                            <Badge className="max-w-full whitespace-normal bg-purple-500 text-left leading-tight sm:whitespace-nowrap sm:text-center sm:leading-normal">
                              <Package className="mr-1 h-3 w-3 shrink-0" />{t(confirmacionFijada ? "Liquidación pendiente" : "Pendiente de Confirmación")}</Badge>
                          )}
                        </div>
                        <CardDescription className="break-words">{t(solicitud.categoria?.nombre || "")}</CardDescription>
                      </div>
                      <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 text-left sm:block sm:w-auto sm:shrink-0 sm:text-right">
                        <p className="min-w-0 break-words text-2xl font-bold">
                          {formatearPrecioEuros(trabajo?.precio_acordado, idioma)}
                        </p>
                        {pagado ? (
                          <Badge
                            variant="outline"
                            className="max-w-full whitespace-normal bg-transparent text-left leading-tight text-emerald-500 border-emerald-500/50 sm:whitespace-nowrap sm:text-center sm:leading-normal"
                          >
                            <ShieldCheck className="mr-1 h-3 w-3 shrink-0" />{t("Pagado · Protegido")}</Badge>
                        ) : trabajo?.estado === "pendiente_pago" ? (
                          <Badge
                            variant="outline"
                            className="max-w-full whitespace-normal bg-transparent text-left leading-tight text-amber-500 border-amber-500/50 sm:whitespace-nowrap sm:text-center sm:leading-normal"
                          >
                            <CreditCard className="mr-1 h-3 w-3 shrink-0" />{t("Pendiente de pago")}</Badge>
                        ) : trabajo?.escrow?.estado === "reembolsado" ? (
                          <Badge
                            variant="outline"
                            className="max-w-full whitespace-normal bg-transparent text-left leading-tight text-blue-500 border-blue-500/50 sm:whitespace-nowrap sm:text-center sm:leading-normal"
                          >{t("Reembolsado")}</Badge>
                        ) : null}
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="min-w-0 space-y-6 px-4 sm:px-6">
                    <AvisosTarjeta avisos={avisosSolicitud(solicitud)} onMarcarLeidas={marcarLeidas} />
                    <HitosSolicitud solicitud={solicitud} />
                    <AvisoLiquidacionPago escrow={trabajo?.escrow} parte="cliente" />
                    {/* Professional Info */}
                    <div className="flex min-w-0 flex-col items-stretch gap-4 rounded-lg bg-muted/50 p-4 sm:flex-row sm:items-center">
                      <div className="flex min-w-0 items-center gap-4 sm:flex-1">
                        <Avatar className="h-14 w-14 shrink-0">
                          <AvatarImage src={trabajo?.profesional?.foto_perfil || "/placeholder.svg"} />
                          <AvatarFallback>
                            {trabajo?.profesional?.nombre?.[0]}{trabajo?.profesional?.apellido?.[0]}
                          </AvatarFallback>
                        </Avatar>
                        <div className="min-w-0 flex-1">
                          <p className="break-words font-semibold">
                            <EnlacePerfil usuarioId={trabajo?.profesional_id}>
                              {trabajo?.profesional?.nombre} {trabajo?.profesional?.apellido}
                            </EnlacePerfil>
                          </p>
                          <div className="flex items-center gap-2 text-sm text-muted-foreground">
                            <Star className="h-4 w-4 shrink-0 fill-amber-500 text-amber-500" />
                            <span>{trabajo?.profesional?.rating}</span>
                          </div>
                        </div>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        className="w-full bg-transparent sm:ml-auto sm:w-auto sm:shrink-0"
                        onClick={() => handleContactar(trabajo?.profesional_id, solicitud.id, trabajo?.id)}
                      >
                        <MessageSquare className="h-4 w-4 mr-1" />{t("Mensaje")}</Button>
                    </div>

                    {/* Trabajo sin pagar (p. ej. el cliente abandonó la pasarela):
                        siempre debe poder retomar el pago desde aquí. */}
                    {trabajo?.estado === "pendiente_pago" && (
                      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
                        <div className="flex items-start gap-3">
                          <CreditCard className="h-5 w-5 text-amber-600 mt-0.5 shrink-0" />
                          <div>
                            <p className="font-semibold text-amber-700 dark:text-amber-400">{t("Pago pendiente")}</p>
                            <p className="text-sm text-muted-foreground">{t("El trabajo no empezará hasta que completes el pago protegido.")}</p>
                          </div>
                        </div>
                        <Button
                          className="bg-emerald-600 hover:bg-emerald-700 shrink-0"
                          onClick={() => router.push(`/pago/${trabajo.id}`)}
                        >
                          <CreditCard className="h-4 w-4 mr-2" />{t("Pagar ahora")}</Button>
                      </div>
                    )}

                    {/* Cancelación de mutuo acuerdo (antes del pago o en curso) */}
                    {["pendiente_pago", "en_progreso"].includes(trabajo?.estado) && (
                      <CancelacionTrabajo trabajo={trabajo} onChange={refrescarSolicitudes} />
                    )}

                    {/* Condiciones y adjuntos de la oferta aceptada + documentos */}
                    {trabajo && (
                      <div className="min-w-0 space-y-2 overflow-hidden rounded-lg border bg-muted/30 p-4">
                        <p className="text-sm font-medium">{t("Contratación")}</p>
                        {trabajo.oferta?.materiales_incluidos && (
                          <p className="break-words text-sm text-muted-foreground">{t("Materiales:")}{" "}
                            {trabajo.oferta.materiales_incluidos === "si"
                              ? t("incluidos")
                              : trabajo.oferta.materiales_incluidos === "no"
                                ? t("no incluidos")
                                : trabajo.oferta.materiales_incluidos === "parcial"
                                  ? t("parcialmente incluidos")
                                  : trabajo.oferta.materiales_incluidos}
                          </p>
                        )}
                        <AdjuntosLista archivos={trabajo.oferta?.archivos} />
                        <div className="flex min-w-0 flex-wrap gap-3 pt-1">
                          <EnlaceJustificante
                            trabajoId={trabajo.id}
                            className="inline-flex min-w-0 max-w-full items-center gap-1 break-words text-xs text-primary hover:underline"
                          >
                            <FileText className="h-3 w-3 shrink-0" />{" "}{t("Ver justificante y términos")}</EnlaceJustificante>
                        </div>
                      </div>
                    )}

                    <EntregaSolicitud trabajo={trabajo} className="rounded-lg border bg-muted/30 p-4" />

                    {/* Trabajo en disputa: en revisión por el equipo */}
                    {trabajo?.estado === "en_disputa" && (
                      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 flex items-start gap-3">
                        <Scale className="h-5 w-5 text-amber-600 mt-0.5 shrink-0" />
                        <div>
                          <p className="font-semibold text-amber-700 dark:text-amber-400">{t("Trabajo en disputa")}</p>
                          <p className="text-sm text-muted-foreground">{t("El equipo de Diime está revisando el caso. El pago queda retenido hasta que se resuelva (reembolso al cliente o liberación al profesional).")}</p>
                        </div>
                      </div>
                    )}

                    {/* Progress Section */}
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium">{t("Progreso del trabajo")}</span>
                        <span className="text-sm font-bold text-primary">{trabajo?.progreso || 0}%</span>
                      </div>
                      <Progress value={trabajo?.progreso || 0} className="h-3" />

                      <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2 sm:gap-4">
                        <div className="flex min-w-0 items-center gap-2 text-sm">
                          <Calendar className="h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="shrink-0 text-muted-foreground">{t("Inicio:")}</span>
                          <span className="min-w-0 break-words font-medium">
                            {trabajo?.fecha_inicio ? calendarContractDate(trabajo.fecha_inicio).toLocaleDateString(localeDe(idioma), { day: "numeric", month: "short", year: "numeric" }) : "—"}
                          </span>
                        </div>
                        <div className="flex min-w-0 items-center gap-2 text-sm">
                          <Timer className="h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="shrink-0 text-muted-foreground">{t("Entrega estimada:")}</span>
                          <span className="min-w-0 break-words font-medium">
                            {trabajo?.fecha_estimada_fin ? calendarContractDate(trabajo.fecha_estimada_fin).toLocaleDateString(localeDe(idioma), { day: "numeric", month: "short", year: "numeric" }) : "—"}
                          </span>
                        </div>
                      </div>

                      {diasRestantes !== null && !esEntregado && (
                        <div className={`p-3 rounded-lg ${diasRestantes <= 0 ? "bg-red-500/10" : diasRestantes <= 3 ? "bg-amber-500/10" : "bg-blue-500/10"}`}>
                          <p className={`text-sm font-medium ${diasRestantes <= 0 ? "text-red-500" : diasRestantes <= 3 ? "text-amber-500" : "text-blue-500"}`}>
                            {diasRestantes <= 0
                              ? t("Fecha de entrega vencida")
                              : diasRestantes === 1
                                ? t("Entrega mañana")
                                : t("{count} días restantes", { count: diasRestantes })}
                          </p>
                        </div>
                      )}
                    </div>

                    {/* Updates Timeline */}
                    {trabajo?.actualizaciones && trabajo.actualizaciones.length > 0 && (
                      <div className="space-y-3">
                        <h4 className="font-semibold text-sm">{t("Actualizaciones del profesional")}</h4>
                        <div className="space-y-2 max-h-48 overflow-y-auto">
                          {trabajo.actualizaciones.map((update: any, idx: number) => (
                            <div key={idx} className="flex min-w-0 gap-3 text-sm">
                              <div className="flex shrink-0 flex-col items-center">
                                <div className="h-2 w-2 rounded-full bg-primary" />
                                {idx < trabajo.actualizaciones.length - 1 && (
                                  <div className="w-px h-full bg-border" />
                                )}
                              </div>
                              <div className="min-w-0 flex-1 pb-3">
                                <p className="text-muted-foreground text-xs">
                                  {formatearFecha(update.fecha)}
                                </p>
                                <p className="break-words">{update.mensaje}</p>
                                {Boolean(update.progreso) && (
                                  <Badge variant="secondary" className="mt-1">
                                    {update.progreso}{t("% completado")}</Badge>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Abrir disputa mientras el trabajo está en curso (servicio no realizado o va mal) */}
                    {trabajo?.estado === "en_progreso" && (
                      <div className="flex justify-end">
                        <AbrirDisputaDialog trabajoId={trabajo.id} rol="cliente" />
                      </div>
                    )}

                    {/* Action Buttons */}
                    {esEntregado && (
                      <div className="min-w-0 space-y-3 overflow-hidden rounded-lg border border-purple-500/30 bg-purple-500/10 p-4">
                        <div className="flex min-w-0 items-start gap-3">
                          <Package className="mt-0.5 h-5 w-5 shrink-0 text-purple-500" />
                          <div className="min-w-0 flex-1">
                            <p className="break-words font-semibold">{t(confirmacionFijada ? "Entrega confirmada; liquidación pendiente" : "El profesional ha marcado el trabajo como entregado")}</p>
                            <p className="break-words text-sm text-muted-foreground">{t(confirmacionFijada ? "La confirmación ya está registrada. Continúa la misma liquidación cuando se haya resuelto la incidencia." : "Revisa el trabajo realizado y confirma su finalización para liberar el pago.")}</p>
                          </div>
                        </div>
                        {!confirmacionFijada && <AvisoRevisionEntrega fechaEntrega={trabajo.fecha_entrega} />}
                        <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
                          <AlertDialog open={showConfirmDialog && selectedTrabajo?.id === trabajo?.id} onOpenChange={(open) => { if (!actionLoading) setShowConfirmDialog(open) }}>
                            <Button
                              disabled={actionLoading || (liquidando && !confirmacionFijada)}
                              className="h-auto min-h-9 w-full whitespace-normal py-2 sm:h-9 sm:flex-1 sm:whitespace-nowrap"
                              onClick={() => {
                                setSelectedTrabajo(trabajo)
                                setErrorConfirmacion(null)
                                setShowConfirmDialog(true)
                              }}
                            >
                              <CheckCircle2 className="h-4 w-4 mr-1" />{t(confirmacionFijada ? "Reintentar liquidación" : "Confirmar y Liberar Pago")}</Button>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>{t(confirmacionFijada ? "Continuar la liquidación pendiente" : "Confirmar finalización del trabajo")}</AlertDialogTitle>
                                {/* Se habla del importe que SALE DE LA CUSTODIA, no de
                                    lo que acaba cobrando el profesional: lo que Diime
                                    le descuenta a él es cosa entre Diime y él, y el
                                    cliente no tiene por qué saberlo. Por eso "se
                                    libera" y no "el profesional recibirá". */}
                                <AlertDialogDescription>{confirmacionFijada ? t("Se reintentará la operación ya registrada, con los mismos importes. No se realizará un nuevo cobro al cliente.") : <>{t("Al confirmar se libera el pago de")}{" "}
                                  {formatearPrecioEuros(trabajo?.precio_acordado, idioma)}{" "}{t("pendiente de liquidación y el trabajo queda cerrado. Esta acción no se puede deshacer. ¿Confirmas que el trabajo se ha completado satisfactoriamente?")}</>}</AlertDialogDescription>
                              </AlertDialogHeader>
                              {errorConfirmacion && <p role="alert" className="text-sm text-destructive">{t(errorConfirmacion)}</p>}
                              <AlertDialogFooter>
                                <AlertDialogCancel disabled={actionLoading}>{t("Cancelar")}</AlertDialogCancel>
                                <AlertDialogAction disabled={actionLoading} onClick={(event) => { event.preventDefault(); void handleConfirmarTrabajo(trabajo) }}>{t(actionLoading ? "Procesando…" : confirmacionFijada ? "Reintentar liquidación" : "Sí, confirmar y pagar")}</AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                          <Button
                            variant="outline"
                            disabled={actionLoading || liquidando}
                            className="h-auto min-h-9 w-full whitespace-normal bg-transparent py-2 text-destructive border-destructive/50 hover:bg-destructive/10 sm:h-9 sm:w-auto sm:shrink-0 sm:whitespace-nowrap"
                            onClick={() => {
                              setSelectedTrabajo(trabajo)
                              setRejectReason("")
                              setRejectFiles([])
                              setUploadingRejectFiles(false)
                              setShowRejectDialog(true)
                            }}
                          >
                            <XCircle className="h-4 w-4 mr-1" />{t("Rechazar entrega")}</Button>
                        </div>
                        <p className="break-words pt-1 text-center text-xs text-muted-foreground">{t("Si rechazas la entrega, el pago sigue retenido y el equipo de Diime decidirá según las pruebas y los términos acordados.")}</p>
                      </div>
                    )}
                  </CardContent>
                </Card>
              )
            })
          )}
        </TabsContent>
          )
        })}

        {/* Historial Tab */}
        <TabsContent value="historial" className="space-y-4">
          {solicitudesCompletadas.length === 0 && contratosCancelados.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-12">
                <CheckCircle2 className="h-12 w-12 text-muted-foreground mb-4" />
                <p className="text-lg font-medium">{t("No tienes proyectos completados")}</p>
                <p className="text-muted-foreground text-center mt-1">{t("Los proyectos finalizados aparecerán aquí")}</p>
              </CardContent>
            </Card>
          ) : (
            <>
            {solicitudesCompletadas.map((solicitud) => {
              const hasReview = solicitud.trabajo?.review_cliente_id
              return (
                <Card key={solicitud.id} id={`solicitud-${solicitud.id}`} tabIndex={-1} className={`scroll-mt-24 overflow-hidden border-emerald-500/20 bg-emerald-500/5 ${estiloAviso(solicitud)}`}>
                  <CardContent className="p-4 sm:p-6">
                    <AvisosTarjeta avisos={avisosSolicitud(solicitud)} onMarcarLeidas={marcarLeidas} />
                    <div className="flex min-w-0 flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex min-w-0 items-start gap-3 sm:items-center sm:gap-4">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 sm:h-12 sm:w-12">
                          <CheckCircle2 className="h-6 w-6 text-emerald-500" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="break-words font-semibold leading-snug">{solicitud.titulo}</p>
                          <p className="mt-1 break-words text-sm text-muted-foreground">{t("Completado el")}{" "}{solicitud.trabajo?.fecha_fin
                              ? formatearFecha(solicitud.trabajo.fecha_fin)
                              : formatearFecha(solicitud.created_at)}
                          </p>
                          {solicitud.trabajo?.profesional && (
                            <p className="break-words text-sm text-muted-foreground">{t("Profesional:")}{" "}{solicitud.trabajo.profesional.nombre} {solicitud.trabajo.profesional.apellido}
                            </p>
                          )}
                          {solicitud.trabajo?.id && (
                            <EnlaceJustificante
                              trabajoId={solicitud.trabajo.id}
                              className="mt-2 inline-flex max-w-full items-center gap-1 break-words text-xs text-primary hover:underline"
                            >
                              <FileText className="h-3 w-3 shrink-0" />{" "}{t("Ver justificante y términos")}</EnlaceJustificante>
                          )}
                          <EntregaSolicitud trabajo={solicitud.trabajo} className="mt-3" />
                        </div>
                      </div>
                      <div className="flex w-full items-center justify-between gap-3 border-t border-emerald-500/20 pt-3 sm:w-auto sm:shrink-0 sm:flex-col sm:items-end sm:justify-center sm:border-0 sm:pt-0 sm:text-right">
                        <p className="shrink-0 text-lg font-bold">
                          {formatearPrecioEuros(solicitud.trabajo?.precio_acordado || solicitud.presupuesto_max, idioma)}
                        </p>
                        {hasReview ? (
                          <Badge variant="outline" className="shrink-0 border-emerald-500/50 bg-transparent text-emerald-500 sm:mt-2">
                            <Check className="mr-1 h-3 w-3" />{t("Valorado")}</Badge>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-auto min-h-9 max-w-full whitespace-normal bg-transparent text-left sm:mt-2 sm:whitespace-nowrap"
                            onClick={() => {
                              setSelectedTrabajo(solicitud.trabajo)
                              setShowReviewDialog(true)
                            }}
                          >
                            <Star className="mr-1 h-4 w-4 shrink-0" />{t("Dejar valoración")}</Button>
                        )}
                      </div>
                    </div>
                    <HitosSolicitud solicitud={solicitud} className="mt-3" />
                    <AvisoLiquidacionPago escrow={solicitud.trabajo?.escrow} parte="cliente" />
                  </CardContent>
                </Card>
              )
            })}
            {contratosCancelados.map((trabajo) => (
              <Card key={trabajo.id} id={`trabajo-${trabajo.id}`} tabIndex={-1} className="scroll-mt-24 border-destructive/20">
                <CardContent className="space-y-3 p-4 sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0"><p className="break-words font-semibold">{trabajo.titulo}</p>
                      <p className="break-words text-sm text-muted-foreground">{t("Profesional:")} {trabajo.profesional?.nombre} {trabajo.profesional?.apellido}</p>
                    </div>
                    <Badge variant="outline">{t("Cancelado")}</Badge>
                  </div>
                  <p className="text-sm">{formatearPrecioEuros(trabajo.precio_acordado, idioma)}</p>
                  <EntregaSolicitud trabajo={trabajo} />
                  <AvisoLiquidacionPago escrow={trabajo.transaccion_escrow} parte="cliente" />
                  <div className="flex flex-wrap gap-4 text-sm">
                    <EnlaceJustificante className="inline-flex items-center gap-1 text-primary hover:underline" trabajoId={trabajo.id}><FileText className="h-4 w-4" />{t("Ver justificante y términos")}</EnlaceJustificante>
                    <Button size="sm" variant="outline" onClick={() => handleContactar(trabajo.profesional_id, trabajo.solicitud_id, trabajo.id)}><MessageSquare className="mr-1 h-4 w-4" />{t("Ver conversación")}</Button>
                  </div>
                </CardContent>
              </Card>
            ))}
            </>
          )}
        </TabsContent>

        {/* Seguimiento de disputas: las que ha abierto el cliente y las que el
            profesional ha abierto contra él. */}
        <TabsContent value="disputas" id="disputas-cliente" tabIndex={-1} className="scroll-mt-24 space-y-4">
          <MisDisputas rol="cliente" onCount={setDisputasCount} />
        </TabsContent>
      </Tabs>

      {/* Review Dialog */}
      <Dialog open={showReviewDialog} onOpenChange={(open) => { if (!actionLoading) setShowReviewDialog(open) }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("Valorar al profesional")}</DialogTitle>
            <DialogDescription>{t("Tu valoración ayuda a otros clientes y motiva a los profesionales a dar lo mejor de sí.")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-6 py-4">
            {/* Star Rating */}
            <div className="space-y-2">
              <label className="text-sm font-medium">{t("Puntuación")}</label>
              <div className="flex items-center justify-center gap-2">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    aria-label={`${t("Puntuación")}: ${star}/5`}
                    aria-pressed={reviewRating === star}
                    disabled={actionLoading}
                    onMouseEnter={() => setReviewHover(star)}
                    onMouseLeave={() => setReviewHover(0)}
                    onClick={() => setReviewRating(star)}
                    className="transition-transform hover:scale-110"
                  >
                    <Star
                      className={`h-8 w-8 transition-colors ${
                        star <= (reviewHover || reviewRating)
                          ? "fill-amber-500 text-amber-500"
                          : "text-muted-foreground"
                      }`}
                    />
                  </button>
                ))}
              </div>
              <p className="text-center text-sm text-muted-foreground">
                {reviewRating === 1 && t("Muy malo")}
                {reviewRating === 2 && t("Malo")}
                {reviewRating === 3 && t("Aceptable")}
                {reviewRating === 4 && t("Bueno")}
                {reviewRating === 5 && t("Excelente")}
              </p>
            </div>

            {/* Comment */}
            <div className="space-y-2">
              <label htmlFor="solicitud-review-comentario" className="text-sm font-medium">{t("Comentario")}</label>
              <Textarea
                id="solicitud-review-comentario"
                disabled={actionLoading}
                placeholder={t("Describe tu experiencia con este profesional...")}
                value={reviewComentario}
                onChange={(e) => setReviewComentario(e.target.value)}
                rows={4}
              />
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" className="bg-transparent" disabled={actionLoading} onClick={() => {
              setShowReviewDialog(false)
              setSelectedTrabajo(null)
              setReviewRating(5)
              setReviewComentario("")
            }}>{t("Omitir")}</Button>
            <Button onClick={handleSubmitReview} disabled={actionLoading || !reviewComentario.trim()}>
              {actionLoading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Send className="h-4 w-4 mr-2" />}{t("Enviar valoración")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rechazar entrega → abre disputa (no reembolsa automáticamente) */}
      <Dialog open={showRejectDialog} onOpenChange={(open) => { if (!actionLoading && !uploadingRejectFiles) setShowRejectDialog(open) }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-destructive">{t("Rechazar la entrega")}</DialogTitle>
            <DialogDescription>{t("Si la entrega no cumple lo acordado, puedes rechazarla. El pago")}{" "}
              <span className="font-medium">{t("no se reembolsa automáticamente")}</span>{t(": la transferencia queda bloqueada y el equipo de Diime decidirá según las pruebas y los términos acordados.")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-muted-foreground flex items-start gap-2">
              <Scale className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
              <span>{t("Se abrirá una disputa. Diime revisará los archivos de la entrega y las pruebas que adjuntes al rechazo junto con lo acordado antes de decidir si te reembolsa o libera el pago al profesional.")}</span>
            </div>

            <div className="space-y-2">
              <label htmlFor="motivo-rechazo-entrega" className="text-sm font-medium">{t("Motivo del rechazo *")}</label>
              <Textarea
                id="motivo-rechazo-entrega"
                disabled={actionLoading || uploadingRejectFiles}
                maxLength={5000}
                placeholder={t("Explica por qué la entrega no cumple lo acordado...")}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                rows={4}
              />
            </div>
            <EntregaAdjuntos context="rechazo" archivos={rejectFiles} onChange={setRejectFiles} disabled={actionLoading} onUploadingChange={setUploadingRejectFiles} />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" className="bg-transparent" disabled={actionLoading || uploadingRejectFiles} onClick={() => {
              setShowRejectDialog(false)
              setRejectReason("")
              setRejectFiles([])
            }}>{t("Cancelar")}</Button>
            <Button
              variant="destructive"
              onClick={() => handleRechazarTrabajo(selectedTrabajo)}
              disabled={actionLoading || uploadingRejectFiles || !rejectReason.trim()}
            >
              {actionLoading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <XCircle className="h-4 w-4 mr-2" />}{t("Rechazar y abrir disputa")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Editar demanda */}
      <Dialog open={!!editSolicitud} onOpenChange={(o) => !o && setEditSolicitud(null)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t(editSolicitud?.historial_pagado ? "Publicar una copia" : "Editar demanda")}</DialogTitle>
            <DialogDescription>{t(editSolicitud?.historial_pagado ? "Revisa las nuevas condiciones. La demanda y el contrato anteriores se conservarán sin cambios." : "Modifica los datos de tu demanda. Solo es posible mientras siga abierta.")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">{t("Tipo de servicio")}</label>
              <SelectCategoriaJerarquico
                value={editForm.categoria}
                onChange={(categoria) => setEditForm({ ...editForm, categoria })}
                placeholder={t("Selecciona un servicio")}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="demanda-titulo" className="text-sm font-medium">{t("Título")}</label>
              <Input id="demanda-titulo" value={editForm.titulo} onChange={(e) => setEditForm({ ...editForm, titulo: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="demanda-descripcion" className="text-sm font-medium">{t("Descripción")}</label>
              <Textarea
                id="demanda-descripcion"
                rows={4}
                value={editForm.descripcion}
                onChange={(e) => setEditForm({ ...editForm, descripcion: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="demanda-ubicacion" className="text-sm font-medium">{t("Ubicación")}</label>
              <Input id="demanda-ubicacion" value={editForm.ubicacion} onChange={(e) => setEditForm({ ...editForm, ubicacion: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="demanda-urgencia" className="text-sm font-medium">{t("¿Cuándo necesitas el trabajo?")}</label>
              <select id="demanda-urgencia"
                className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
                value={editForm.urgencia}
                onChange={(e) => setEditForm({ ...editForm, urgencia: e.target.value })}
              >
                {/* Las mismas opciones y las mismas palabras que al publicar:
                    antes aquí ponía "Alta/Media/Baja" y el cliente no reconocía
                    lo que había elegido ("Esta semana", "Este mes"…). */}
                {URGENCIAS.map((u) => (
                  <option key={u.id} value={u.id}>
                    {t(u.etiqueta)}
                  </option>
                ))}
                <option value={OPCION_FECHA_EXACTA}>{t("En una fecha concreta")}</option>
              </select>
              {editForm.urgencia === OPCION_FECHA_EXACTA && (
                <div className="space-y-1.5 pt-2">
                  <label htmlFor="demanda-fecha-final" className="text-sm font-medium">{t(editaPorHitos ? "Fecha final del trabajo" : "Fecha exacta")}</label>
                  <Input id="demanda-fecha-final" type="date"
                    min={fechaHoyEnEspana()}
                    value={editForm.fecha_necesaria}
                    onChange={(e) => setEditForm({ ...editForm, fecha_necesaria: e.target.value })} />
                </div>
              )}
            </div>
            {editaPorHitos ? <div className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="demanda-total-hitos" className="text-sm font-medium">{t("Presupuesto máximo total (€)")}</label>
                <Input id="demanda-total-hitos" type="number" inputMode="decimal" min="1" step="0.01"
                  value={editForm.presupuesto_max} onChange={event => setEditForm({ ...editForm, presupuesto_max: event.target.value })} />
              </div>
              <PlanHitosEditor sugerencia value={editForm.hitos} totalCentimos={totalEdicion} fechaFinal={fechaFinalEdicion} disabled={actionLoading}
                onChange={hitos => setEditForm({ ...editForm, hitos })} error={errorReparto} />
            </div> : <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="demanda-presupuesto_min" className="text-sm font-medium">{t("Presupuesto mín. (€)")}</label>
                <Input
                  id="demanda-presupuesto_min"
                  type="number"
                  value={editForm.presupuesto_min}
                  onChange={(e) => setEditForm({ ...editForm, presupuesto_min: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="demanda-presupuesto_max" className="text-sm font-medium">{t("Presupuesto máx. (€)")}</label>
                <Input
                  id="demanda-presupuesto_max"
                  type="number"
                  value={editForm.presupuesto_max}
                  onChange={(e) => setEditForm({ ...editForm, presupuesto_max: e.target.value })}
                />
              </div>
            </div>}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" className="bg-transparent" onClick={() => setEditSolicitud(null)}>{t("Cancelar")}</Button>
            <Button onClick={handleGuardarEdicion} disabled={actionLoading || !!errorReparto}>
              {actionLoading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Check className="h-4 w-4 mr-2" />}{t(editSolicitud?.historial_pagado ? "Publicar copia" : "Guardar cambios")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Confirmar aceptación de oferta: informa de los gastos de servicio */}
      <AlertDialog open={!!acceptOfertaTarget} onOpenChange={(o) => !o && setAcceptOfertaTarget(null)}>
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" onCloseAutoFocus={(event) => {
          if (acceptOfertaTrigger.current?.isConnected) {
            event.preventDefault()
            acceptOfertaTrigger.current.focus()
          }
        }}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Aceptar oferta y continuar al pago")}</AlertDialogTitle>
            <AlertDialogDescription>{t("Vas a aceptar la oferta de")}{" "}
              {formatearPrecioEuros(acceptOfertaTarget?.oferta?.precio, idioma)}{" "}{t("para \"")}{acceptOfertaTarget?.solicitud?.titulo}{t("\". Al pagar, Diime añadirá los gastos de servicio de la plataforma (")}{PLATFORM_CONFIG.comisionClientePorcentaje}{t("%, mín. 2€; IVA del")}{" "}
              {PLATFORM_CONFIG.ivaDiimePorcentaje}{t("% incluido). El precio de la oferta es el precio final indicado por el profesional.")}</AlertDialogDescription>
          </AlertDialogHeader>
          {acceptOfertaTarget?.oferta?.precio != null && (
            <div className="rounded-lg border bg-muted/40 p-4 space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t("Precio final del servicio")}</span>
                <span>{formatearPrecioEuros(acceptOfertaTarget.oferta.precio, idioma)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t("Gastos de servicio Diime (")}{PLATFORM_CONFIG.comisionClientePorcentaje}{t("%; IVA del")}{" "}
                  {PLATFORM_CONFIG.ivaDiimePorcentaje}{t("% incluido)")}</span>
                <span>
                  {formatearPrecioEuros(calcularTotalCliente(acceptOfertaTarget.oferta.precio).comisionCliente, idioma)}
                </span>
              </div>
              <Separator />
              <div className="flex justify-between font-semibold">
                <span>{t("Total a pagar")}</span>
                <span className="text-primary">
                  {formatearPrecioEuros(calcularTotalCliente(acceptOfertaTarget.oferta.precio).totalCliente, idioma)}
                </span>
              </div>
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (acceptOfertaTarget) {
                  handleAceptarOferta(acceptOfertaTarget.oferta, acceptOfertaTarget.solicitud)
                  setAcceptOfertaTarget(null)
                }
              }}
            >
              <Check className="h-4 w-4 mr-2" />{t("Aceptar y pagar")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Confirmar rechazo de oferta */}
      <AlertDialog open={!!rejectOfertaTarget} onOpenChange={(o) => !o && setRejectOfertaTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("¿Rechazar esta oferta?")}</AlertDialogTitle>
            <AlertDialogDescription>{t("Se rechazará la oferta de")}{" "}{formatearPrecioEuros(rejectOfertaTarget?.precio, idioma)}{t(". El profesional será notificado y no podrás deshacer esta acción.")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault()
                handleRechazarOferta()
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={actionLoading}
            >
              {actionLoading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <XCircle className="h-4 w-4 mr-2" />}{t("Rechazar oferta")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Confirmar borrado */}
      <AlertDialog open={!!deleteSolicitud} onOpenChange={(o) => !o && setDeleteSolicitud(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("¿Borrar esta demanda?")}</AlertDialogTitle>
            <AlertDialogDescription>{t("Se eliminará \"")}{deleteSolicitud?.titulo}{t("\" de forma permanente. Esta acción no se puede deshacer.")}{/* Las ofertas se borran en cascada con la demanda: hay que decirlo
                  antes, no después. */}
              {(() => {
                const vivas = (deleteSolicitud?.ofertas || []).filter(
                  (o: any) => !["aceptada", "rechazada", "retirada"].includes(o.estado),
                ).length
                if (vivas === 0) return null
                return (
                  <span className="block mt-2 text-destructive">
                    {vivas === 1
                      ? t("Perderás la oferta que has recibido, y avisaremos al profesional que la envió.")
                      : t("Perderás las {count} ofertas que has recibido, y avisaremos a los profesionales que las enviaron.", { count: vivas })}
                  </span>
                )
              })()}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault()
                handleBorrar()
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={actionLoading}
            >
              {actionLoading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Trash2 className="h-4 w-4 mr-2" />}{t("Borrar")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

    </div>
  )
}
