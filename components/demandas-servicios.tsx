"use client"

import { solicitarReautenticacion } from "@/lib/auth-redirect"

import { SelectorIdentidadEmpresa } from "@/components/selector-identidad-empresa"
import { IdentidadEmpresa } from "@/components/identidad-empresa"
import { useT, useIdioma } from "@/components/idioma-provider"
import { localeDe } from "@/lib/i18n"

import type React from "react"
import { useState, useEffect, useRef } from "react"
import { Card, CardContent } from "@/components/ui/card"
import { formatearRangoPresupuesto } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { RangoPrecio } from "@/components/rango-precio"
import { PRECIO_MAX } from "@/lib/precios"
import { PlazoNecesidad } from "@/components/plazo-necesidad"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Separator } from "@/components/ui/separator"
import {
  MapPin,
  Clock,
  Send,
  Paperclip,
  X,
  Filter,
  Users,
  Search,
  SlidersHorizontal,
  AlertCircle,
  Eye,
  MessageSquare,
  Loader2,
  CheckCircle2,
  Briefcase,
  Calendar,
  FileText,
  Bell,
} from "lucide-react"
import { uploadFile } from "@/lib/upload-helpers"
import { toast } from "@/hooks/use-toast"
import { calcularPagoProveedor, PLATFORM_CONFIG, formatearPrecio } from "@/lib/comisiones"
import { Checkbox } from "@/components/ui/checkbox"
import { crearOferta } from "@/app/actions/ofertas"
import { obtenerSolicitudesAbiertas } from "@/app/actions/solicitudes"
import { crearConversacion } from "@/app/actions/messages"
import { useRouter, useSearchParams } from "next/navigation"
import { createClient } from "@/lib/supabase/client"
import { isAuthRetryableFetchError } from "@supabase/supabase-js"
import { almacenBorradorOferta, guardarBorradorOferta, leerBorradorOferta, borrarBorradorOferta } from "@/lib/borrador-oferta"
import { PROVINCIAS_ES } from "@/lib/provincias"
import { SelectCategoriaJerarquico } from "@/components/select-categoria-jerarquico"
import { AdjuntosLista } from "@/components/adjuntos-lista"
import { PresetsFiltrosDemandas } from "@/components/presets-filtros-demandas"
import type { FiltrosDemandas } from "@/lib/presets-demandas"
import { useNotificacionesSeccion } from "@/hooks/use-notificaciones-seccion"
import { AvisosTarjeta, type AvisoTarjeta } from "@/components/avisos-tarjeta"
import { ModalidadPagoSelector, PlanHitosEditor, nuevoHito } from "@/components/hitos/plan-hitos-editor"
import { HitosSolicitud } from "@/components/hitos/resumen-plan-hitos"
import { validarPlanHitos, type HitoBorrador, type ModalidadPago } from "@/lib/hitos"

type ClientePublico = {
  id?: string
  nombre: string
  apellido: string
  foto_perfil?: string
  ubicacion?: string
  bio?: string
  fecha_registro?: string
  created_at?: string
  cuenta_eliminada?: string | null
}

type Demanda = {
  modalidad_pago?: ModalidadPago
  hitos_sugeridos?: HitoBorrador[]
  empresa?: { id: string; nombre: string } | null
  id: string
  titulo: string
  descripcion: string
  categoria: { nombre: string }
  cliente_id: string
  cliente: ClientePublico | null
  ubicacion: string
  presupuesto_min: number
  presupuesto_max: number
  created_at: string
  urgencia: "urgente" | "baja" | "media" | "alta"
  fecha_necesaria?: string | null
  estado: "abierta" | "en-revision" | "cerrada"
  total_ofertas: number
  // Archivos que el cliente adjuntó al publicar la demanda (fotos, PDFs...).
  archivos?: string[]
}

type ClienteSeleccionado = {
  cliente: ClientePublico
  demanda: Demanda
}


// Mismas categorías que /profesionales, el formulario de publicar demanda y el
// "Tipo de Servicio" del homepage: fuente única en lib/categorias.ts.

const UBICACIONES = ["Toda España", ...PROVINCIAS_ES]


function formatTimeAgo(dateString: string, t: ReturnType<typeof useT>, idioma: "es" | "en"): string {
  const date = new Date(dateString)
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffMins = Math.floor(diffMs / 60000)
  const diffHours = Math.floor(diffMs / 3600000)
  const diffDays = Math.floor(diffMs / 86400000)

  if (diffMins < 60) return t("Hace {count} min", { count: diffMins })
  if (diffHours < 24) return t("Hace {count}h", { count: diffHours })
  if (diffDays === 1) return t("Ayer")
  if (diffDays < 7) return t("Hace {count} días", { count: diffDays })
  return date.toLocaleDateString(localeDe(idioma), { day: "numeric", month: "short" })
}

export default function DemandasServicios() {
  const t = useT()
  const { idioma } = useIdioma()

  const [filtroCategoria, setFiltroCategoria] = useState<string>("Todas las categorías")
  const [filtroUbicacion, setFiltroUbicacion] = useState<string>("Toda España")
  const [filtroTiempo, setFiltroTiempo] = useState<string>("todos")
  const [rangoPresupuesto, setRangoPresupuesto] = useState<[number, number]>([0, PRECIO_MAX])
  const [busqueda, setBusqueda] = useState("")
  const [ordenarPor, setOrdenarPor] = useState<"recientes" | "antiguos" | "presupuesto-alto" | "presupuesto-bajo" | "menos-ofertas">("recientes")
  const [mostrarFiltros, setMostrarFiltros] = useState(false)
  const [soloNovedades, setSoloNovedades] = useState(false)
  const { pendientes, paraEntidad, marcarLeidas } = useNotificacionesSeccion("/demandas")
  const [avisosDetalle, setAvisosDetalle] = useState<AvisoTarjeta[]>([])
  const avisosMostrados = useRef(new Set<string>())
  const enlaceAbierto = useRef("")
  const searchParams = useSearchParams()
  const solicitudDelEnlace = searchParams.get("solicitud") || undefined

  const [empresaId, setEmpresaId] = useState<string | null>(null)
  const [dialogAbierto, setDialogAbierto] = useState(false)
  const [demandaSeleccionada, setDemandaSeleccionada] = useState<Demanda | null>(null)
  const [dialogDetalles, setDialogDetalles] = useState(false)
  const [dialogPerfilCliente, setDialogPerfilCliente] = useState(false)
  const [clienteSeleccionado, setClienteSeleccionado] = useState<ClienteSeleccionado | null>(null)
  const [contactando, setContactando] = useState(false)
  const [usuarioActualId, setUsuarioActualId] = useState<string | null>(null)
  const cuentaAvisos = useRef<string | null>(null)
  const router = useRouter()
  const [attachedFiles, setAttachedFiles] = useState<File[]>([])
  const [adjuntosPendientes, setAdjuntosPendientes] = useState<string[]>([])
  const borradorRestaurado = useRef("")
  const autorBorrador = useRef<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  // Aceptación explícita de los gastos de servicio, requerida en cada oferta.
  const [aceptaGastos, setAceptaGastos] = useState(false)
  const [modalidadPago, setModalidadPago] = useState<ModalidadPago>("unico")
  const [hitos, setHitos] = useState<HitoBorrador[]>([])
  const [demandas, setDemandas] = useState<Demanda[]>([])
  const [loading, setLoading] = useState(true)

  const limpiarFiltros = () => {
    setFiltroCategoria("Todas las categorías")
    setFiltroUbicacion("Toda España")
    setFiltroTiempo("todos")
    setRangoPresupuesto([0, PRECIO_MAX])
    setBusqueda("")
    setSoloNovedades(false)
  }

  const aplicarFiltrosGuardados = (filtros: FiltrosDemandas) => {
    setFiltroCategoria(filtros.categoria)
    setFiltroUbicacion(filtros.ubicacion)
    setFiltroTiempo(filtros.tiempo)
    setRangoPresupuesto(filtros.presupuesto)
    setBusqueda(filtros.busqueda)
    setOrdenarPor(filtros.orden)
    setSoloNovedades(false)
  }

  const [formData, setFormData] = useState({
    precio: "",
    duracion: "",
    unidadTiempo: "dias",
    descripcion: "",
    materiales: "",
  })
  const fechaFinal = demandaSeleccionada?.fecha_necesaria
  const errorPlan = modalidadPago === "hitos" ? validarPlanHitos(hitos, Math.round(Number(formData.precio) * 100), fechaFinal) : null

  useEffect(() => {
    const autor = autorBorrador.current
    if (!dialogAbierto || !demandaSeleccionada || !autor || (usuarioActualId && usuarioActualId !== autor)) return
    const guardar = () => guardarBorradorOferta(almacenBorradorOferta(), {
      usuarioId: autor, solicitudId: demandaSeleccionada.id, empresaId,
      modalidadPago, hitos, valores: formData, adjuntos: [...adjuntosPendientes, ...attachedFiles.map(file => file.name)],
    })
    guardar()
    const caducada = (evento: Event) => {
      if (guardar()) (evento as CustomEvent<{ ruta: string }>).detail.ruta = `/demandas?solicitud=${demandaSeleccionada.id}&reanudarOferta=1`
    }
    window.addEventListener("diime:sesion-caducada", caducada)
    return () => window.removeEventListener("diime:sesion-caducada", caducada)
  }, [dialogAbierto, demandaSeleccionada, empresaId, formData, adjuntosPendientes, attachedFiles, usuarioActualId, modalidadPago, hitos])

  useEffect(() => {
    let activo = true
    let revisionSesion = 0
    const supabase = createClient()
    async function cargarDemandas() {
      const revision = revisionSesion
      setLoading(true)
      // Quién soy, para no ofrecerme pujar ni escribirme en mis propias
      // demandas (el servidor lo rechaza igualmente, pero el botón no debería
      // ni aparecer).
      try {
        const [{ data: { user } }, result] = await Promise.all([
          supabase.auth.getUser(),
          obtenerSolicitudesAbiertas(solicitudDelEnlace),
        ])
        if (!activo) return
        if (revision === revisionSesion) setUsuarioActualId(user?.id ?? null)
        // Solo demandas reales: nada de datos de ejemplo.
        setDemandas(result.data || [])
      } finally {
        if (activo) setLoading(false)
      }
    }
    void cargarDemandas().catch(() => {})
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      revisionSesion += 1
      if (activo) setUsuarioActualId(session?.user.id ?? null)
    })
    return () => { activo = false; data.subscription.unsubscribe() }
  }, [solicitudDelEnlace])

  useEffect(() => {
    if (cuentaAvisos.current && cuentaAvisos.current !== usuarioActualId) {
      setAvisosDetalle([])
      avisosMostrados.current.clear()
      setDialogDetalles(false)
    }
    cuentaAvisos.current = usuarioActualId
  }, [usuarioActualId])

  useEffect(() => {
    const autor = autorBorrador.current
    // Session expiry keeps the draft available for reauthentication. A
    // different signed-in account must not see that actor's in-memory form.
    if (!usuarioActualId || !autor || usuarioActualId === autor) return
    if (dialogAbierto && demandaSeleccionada) guardarBorradorOferta(almacenBorradorOferta(), {
      usuarioId: autor, solicitudId: demandaSeleccionada.id, empresaId,
      modalidadPago, hitos, valores: formData, adjuntos: [...adjuntosPendientes, ...attachedFiles.map(file => file.name)],
    })
    autorBorrador.current = null
    borradorRestaurado.current = ""
    setDialogAbierto(false)
    setFormData({ precio: "", duracion: "", unidadTiempo: "dias", descripcion: "", materiales: "" })
    setAttachedFiles([])
    setAdjuntosPendientes([])
    setAceptaGastos(false)
    setEmpresaId(null)
  }, [usuarioActualId, dialogAbierto, demandaSeleccionada, empresaId, formData, adjuntosPendientes, attachedFiles, modalidadPago, hitos])

  // Notification links open the exact request even when saved filters exclude it.
  useEffect(() => {
    const solicitudId = searchParams.get("solicitud")
    const clave = solicitudId ? `${solicitudId}:${searchParams.get("notificacion") || ""}` : ""
    if (!clave) { enlaceAbierto.current = ""; return }
    if (loading || clave === enlaceAbierto.current) return
    const demanda = demandas.find((item) => item.id === solicitudId)
    enlaceAbierto.current = clave
    if (!demanda) {
      toast({ title: t("Esta solicitud ya no está disponible"), description: t("Puede haberse cerrado o eliminado. El aviso conserva el contexto de la solicitud.") })
      return
    }
    avisosMostrados.current.clear()
    setAvisosDetalle([])
    setDemandaSeleccionada(demanda)
    setDialogDetalles(true)
  }, [searchParams, loading, demandas, t])

  useEffect(() => {
    const solicitudId = searchParams.get("solicitud")
    if (loading || !usuarioActualId || !solicitudId || searchParams.get("reanudarOferta") !== "1") return
    const clave = `${usuarioActualId}:${solicitudId}`
    if (borradorRestaurado.current === clave) return
    const borrador = leerBorradorOferta(almacenBorradorOferta(), usuarioActualId, solicitudId)
    const demanda = demandas.find(item => item.id === solicitudId)
    if (!borrador || !demanda) return
    borradorRestaurado.current = clave
    autorBorrador.current = usuarioActualId
    setDemandaSeleccionada(demanda)
    setFormData(borrador.valores)
    setModalidadPago(borrador.modalidadPago ?? "unico")
    setHitos(borrador.hitos ?? [])
    setEmpresaId(borrador.empresaId)
    setAdjuntosPendientes(borrador.adjuntos)
    setAceptaGastos(false)
    setDialogDetalles(false)
    setDialogAbierto(true)
  }, [searchParams, usuarioActualId, loading, demandas])

  // Entering the section leaves badges intact. Only the opened request's notices
  // are acknowledged, with their full context retained inside the details dialog.
  useEffect(() => {
    if (!dialogDetalles || !demandaSeleccionada) return
    const avisos = paraEntidad({ solicitudId: demandaSeleccionada.id }).filter((aviso) => !avisosMostrados.current.has(aviso.id))
    if (!avisos.length) return
    for (const aviso of avisos) avisosMostrados.current.add(aviso.id)
    setAvisosDetalle((actuales) => [...actuales, ...avisos])
    void marcarLeidas(avisos.map((aviso) => aviso.id))
  }, [dialogDetalles, demandaSeleccionada, pendientes, paraEntidad, marcarLeidas])

  const demandasFiltradas = demandas.filter((d) => {
    if (soloNovedades && !paraEntidad({ solicitudId: d.id }).length) return false
    // Category filter
    if (filtroCategoria !== "Todas las categorías" && d.categoria?.nombre !== filtroCategoria) return false

    // Location filter
    if (filtroUbicacion !== "Toda España" && !d.ubicacion.toLowerCase().includes(filtroUbicacion.toLowerCase()))
      return false

    // Budget filter
    if (d.presupuesto_max < rangoPresupuesto[0] || d.presupuesto_min > rangoPresupuesto[1]) return false

    // Time filter
    if (filtroTiempo !== "todos") {
      const diffHours = (Date.now() - new Date(d.created_at).getTime()) / 3600000
      if (filtroTiempo === "hoy" && diffHours > 24) return false
      if (filtroTiempo === "semana" && diffHours > 168) return false
      if (filtroTiempo === "mes" && diffHours > 720) return false
    }

    // Search filter
    if (
      busqueda &&
      !d.titulo.toLowerCase().includes(busqueda.toLowerCase()) &&
      !d.descripcion.toLowerCase().includes(busqueda.toLowerCase())
    )
      return false

    return true
  })

  const demandasOrdenadas = [...demandasFiltradas].sort((a, b) => {
    switch (ordenarPor) {
      case "recientes":
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      case "antiguos":
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
      case "presupuesto-alto":
        return (b.presupuesto_max ?? 0) - (a.presupuesto_max ?? 0)
      case "presupuesto-bajo":
        return (a.presupuesto_min ?? 0) - (b.presupuesto_min ?? 0)
      case "menos-ofertas":
        return (a.total_ofertas ?? 0) - (b.total_ofertas ?? 0)
      default:
        return 0
    }
  })

  const handleVerDetalles = (demanda: Demanda) => {
    avisosMostrados.current.clear()
    setAvisosDetalle([])
    setDemandaSeleccionada(demanda)
    setDialogDetalles(true)
  }

  const cambiarDialogDetalles = (abierto: boolean) => {
    setDialogDetalles(abierto)
    if (!abierto && searchParams.has("solicitud")) {
      const params = new URLSearchParams(searchParams.toString())
      for (const campo of ["solicitud", "notificacion", "aspecto"]) params.delete(campo)
      router.replace(`/demandas${params.size ? `?${params}` : ""}`, { scroll: false })
    }
  }

  const handleVerCliente = (demanda: Demanda) => {
    setClienteSeleccionado({
      cliente: {
        ...(demanda.cliente || {}),
        id: demanda.cliente_id,
        nombre: demanda.cliente?.nombre || "",
        apellido: demanda.cliente?.apellido || "",
      },
      demanda,
    })
    setDialogPerfilCliente(true)
  }

  // "Contactar" no hacía nada: solo cerraba el diálogo. Abre (o recupera) el
  // chat con quien publicó la demanda y lleva a la conversación.
  const handleContactar = async (demanda: Demanda) => {
    if (!demanda.cliente_id) {
      toast({ title: t("No disponible"), description: t("No se ha podido identificar a quien publicó la demanda.") })
      return
    }
    setContactando(true)
    try {
      const supabase = createClient()
      const {
        data: { user },
      } = await supabase.auth.getUser()
      if (!user) {
        toast({ title: t("Inicia sesión"), description: t("Necesitas una cuenta para escribir al cliente.") })
        solicitarReautenticacion(`/demandas?solicitud=${demanda.id}`)
        return
      }
      if (user.id === demanda.cliente_id) {
        toast({ title: t("Es tu demanda"), description: t("No puedes escribirte a ti mismo.") })
        return
      }
      // El vínculo con la solicitud hace que la bandeja identifique a la otra
      // parte como cliente y muestre el encargo que originó el contacto.
      const res = await crearConversacion({ otroUsuarioId: demanda.cliente_id, solicitudId: demanda.id })
      if (res.error || !res.data?.id) {
        toast({ title: t("Error"), description: t(res.error || "No se pudo abrir el chat."), variant: "destructive" })
        return
      }
      setDialogDetalles(false)
      setDialogPerfilCliente(false)
      router.push(`/mensajes?c=${res.data.id}`)
    } catch {
      toast({ title: t("Error"), description: t("No se pudo abrir el chat."), variant: "destructive" })
    } finally {
      setContactando(false)
    }
  }

  const handleEnviarOferta = async (demanda: Demanda) => {
    try {
      const { data: { user } } = await createClient().auth.getUser()
      if (!user) {
        solicitarReautenticacion(`/demandas?solicitud=${demanda.id}`)
        return
      }
      setDemandaSeleccionada(demanda)
      setModalidadPago(demanda.modalidad_pago ?? "unico")
      setHitos((demanda.hitos_sugeridos ?? []).map(hito => ({ ...hito, id: crypto.randomUUID() })))
      autorBorrador.current = user.id
      // La aceptación de gastos es por oferta: se pide de nuevo cada vez.
      setAceptaGastos(false)
      setDialogAbierto(true)
    } catch {
      toast({ title: t("Error"), description: t("No se pudo comprobar tu sesión. Inténtalo de nuevo."), variant: "destructive" })
    }
  }

  const handleSubmitOferta = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!demandaSeleccionada) return
    if (errorPlan) { toast({ title: t("Revisa los hitos"), description: t(errorPlan), variant: "destructive" }); return }
    // Nada de importes ni tiempos negativos o cero.
    if (!(Number.parseFloat(formData.precio) > 0)) {
      toast({ title: t("Precio no válido"), description: t("El precio propuesto debe ser mayor que 0."), variant: "destructive" })
      return
    }
    if (!(Number.parseInt(formData.duracion, 10) > 0)) {
      toast({ title: t("Tiempo no válido"), description: t("El tiempo estimado debe ser mayor que 0."), variant: "destructive" })
      return
    }
    if (!aceptaGastos) {
      toast({
        title: t("Falta aceptar los gastos de servicio"),
        description: t("Debes aceptar los gastos de servicio de Diime antes de enviar la oferta."),
        variant: "destructive",
      })
      return
    }
    setIsSubmitting(true)

    try {
      // getUser may synchronously emit SIGNED_OUT before resolving. Persist
      // before invoking it so AppChrome can safely unmount private content.
      if (autorBorrador.current) guardarBorradorOferta(almacenBorradorOferta(), {
        usuarioId: autorBorrador.current, solicitudId: demandaSeleccionada.id, empresaId,
        modalidadPago, hitos, valores: formData, adjuntos: [...adjuntosPendientes, ...attachedFiles.map(file => file.name)],
      })
      // Validate before uploading or sending. Preserve the draft under its
      // original actor, so a different account cannot inherit their proposal.
      const supabase = createClient()
      const { data: { user }, error } = await supabase.auth.getUser()
      if (error && isAuthRetryableFetchError(error)) throw error
      if (error || !user || user.id !== autorBorrador.current) {
        const autor = autorBorrador.current
        const guardado = autor && guardarBorradorOferta(almacenBorradorOferta(), {
          usuarioId: autor, solicitudId: demandaSeleccionada.id, empresaId,
          modalidadPago, hitos, valores: formData, adjuntos: [...adjuntosPendientes, ...attachedFiles.map(file => file.name)],
        })
        if (!guardado) {
          toast({ title: t("Error"), description: t("No se pudo guardar el borrador. Mantén esta página abierta e inicia sesión en otra pestaña antes de reintentar."), variant: "destructive" })
          return
        }
        solicitarReautenticacion(`/demandas?solicitud=${demandaSeleccionada.id}&reanudarOferta=1`)
        return
      }
      if (adjuntosPendientes.length) {
        toast({ title: t("Faltan los archivos del borrador"), description: t("Vuelve a adjuntarlos o descártalos antes de enviar. No hemos creado una nueva oferta."), variant: "destructive" })
        return
      }
      const uploadResults = await Promise.all(attachedFiles.map((file) => uploadFile(file)))
      // Si falla una subida no se envía la oferta: mandarla sin los adjuntos
      // dejaría al profesional creyendo que el cliente los ha recibido.
      if (uploadResults.some((result) => result === null)) {
        toast({
          title: t("No se pudieron subir los archivos"),
          description: t("Tu oferta no se ha enviado. Inténtalo de nuevo o quita los adjuntos."),
          variant: "destructive",
        })
        setIsSubmitting(false)
        return
      }
      const successfulUploads = uploadResults.map((result) => result!.url)

      const result = await crearOferta({
        empresa_id: empresaId,
        solicitud_id: demandaSeleccionada.id,
        precio: Number.parseFloat(formData.precio),
        tiempo_estimado: Number.parseInt(formData.duracion, 10),
        unidad_tiempo: formData.unidadTiempo,
        descripcion: formData.descripcion,
        materiales_incluidos: formData.materiales,
        archivos: successfulUploads,
        acepta_gastos: aceptaGastos,
        modalidad_pago: modalidadPago,
        plan_hitos: modalidadPago === "hitos" ? hitos : [],
      })

      if (result.error) {
        toast({ title: t("Error"), description: t(result.error), variant: "destructive" })
      } else {
        borrarBorradorOferta(almacenBorradorOferta(), user.id, demandaSeleccionada.id)
        toast({ title: t("Oferta enviada"), description: t("Tu presupuesto ha sido enviado correctamente.") })
        setDialogAbierto(false)
        setFormData({ precio: "", duracion: "", unidadTiempo: "dias", descripcion: "", materiales: "" })
        setAttachedFiles([])
        setAceptaGastos(false)
      }
    } catch (error) {
      toast({ title: t("Error"), description: t("No se pudo enviar la oferta"), variant: "destructive" })
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      const nuevos = Array.from(e.target.files)
      setAttachedFiles([...attachedFiles, ...nuevos])
      setAdjuntosPendientes(actuales => actuales.filter(nombre => !nuevos.some(file => file.name === nombre)))
    }
  }

  const clientePerfil = clienteSeleccionado?.cliente
  const demandasAbiertasCliente = clienteSeleccionado
    ? demandas.filter((demanda) => demanda.cliente_id === clienteSeleccionado.demanda.cliente_id)
    : []
  const fechaRegistroCliente = clientePerfil?.fecha_registro || clientePerfil?.created_at
    ? new Date(clientePerfil.fecha_registro || clientePerfil.created_at!)
    : null
  const miembroDesde = fechaRegistroCliente && !Number.isNaN(fechaRegistroCliente.getTime())
    ? fechaRegistroCliente.toLocaleDateString(localeDe(idioma), { month: "long", year: "numeric" })
    : null

  return (
    <div className="flex flex-col lg:flex-row gap-6">
      {/* Sidebar Filters - Desktop */}
      <aside className="hidden lg:block w-72 shrink-0">
        <Card className="sticky top-24 max-h-[calc(100dvh-7.5rem)] overflow-y-auto overscroll-y-contain [scrollbar-gutter:stable] p-5 space-y-6 bg-card/50 backdrop-blur-sm border-border/50">
          <div>
            <h3 className="font-semibold mb-3 flex items-center gap-2">
              <Filter className="h-4 w-4" />{t("Filtros")}</h3>
            <Separator />
          </div>

          <div className="space-y-2">
            <Label className="text-sm text-muted-foreground">{t("Categoría profesional")}</Label>
            <SelectCategoriaJerarquico
              value={filtroCategoria}
              onChange={setFiltroCategoria}
              opcionTodas="Todas las categorías"
            />
          </div>

          <div className="space-y-2">
            <Label className="text-sm text-muted-foreground">{t("Ubicación")}</Label>
            <Select value={filtroUbicacion} onValueChange={setFiltroUbicacion}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {UBICACIONES.map((ubi) => (
                  <SelectItem key={ubi} value={ubi}>
                    {ubi === "Toda España" ? t(ubi) : ubi}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label className="text-sm text-muted-foreground">{t("Publicado")}</Label>
            <Select value={filtroTiempo} onValueChange={setFiltroTiempo}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">{t("Cualquier momento")}</SelectItem>
                <SelectItem value="hoy">{t("Últimas 24 horas")}</SelectItem>
                <SelectItem value="semana">{t("Última semana")}</SelectItem>
                <SelectItem value="mes">{t("Último mes")}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label className="text-sm text-muted-foreground">{t("Presupuesto")}</Label>
            <RangoPrecio value={rangoPresupuesto} onChange={setRangoPresupuesto} />
          </div>

          <Button
            variant="outline"
            className="w-full bg-transparent"
            onClick={limpiarFiltros}
          >{t("Limpiar filtros")}</Button>
        </Card>
      </aside>

      {/* Main Content */}
      <div className="min-w-0 flex-1 space-y-4">
        <PresetsFiltrosDemandas
          usuarioId={usuarioActualId}
          filtros={{ categoria: filtroCategoria, ubicacion: filtroUbicacion, tiempo: filtroTiempo, presupuesto: rangoPresupuesto, busqueda, orden: ordenarPor }}
          onAplicar={aplicarFiltrosGuardados}
        />
        {/* Search Bar */}
        <div className="flex gap-3">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder={t("Buscar demandas...")}
              value={busqueda}
              maxLength={500}
              onChange={(e) => setBusqueda(e.target.value)}
              className="pl-10 bg-background/50"
            />
          </div>
          <Button
            variant="outline"
            className="lg:hidden bg-transparent"
            onClick={() => setMostrarFiltros(!mostrarFiltros)}
          >
            <SlidersHorizontal className="h-4 w-4 mr-2" />{t("Filtros")}</Button>
        </div>

        {/* Mobile Filters */}
        {mostrarFiltros && (
          <Card className="lg:hidden p-4 space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2 min-w-0">
                <Label className="text-sm text-muted-foreground">{t("Categoría profesional")}</Label>
                <SelectCategoriaJerarquico
                  value={filtroCategoria}
                  onChange={setFiltroCategoria}
                  opcionTodas="Todas las categorías"
                />
              </div>
              <div className="space-y-2 min-w-0">
                <Label className="text-sm text-muted-foreground">{t("Ubicación")}</Label>
                <Select value={filtroUbicacion} onValueChange={setFiltroUbicacion}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder={t("Ubicación")} />
                  </SelectTrigger>
                  <SelectContent>
                    {UBICACIONES.map((ubi) => (
                      <SelectItem key={ubi} value={ubi}>
                        {ubi === "Toda España" ? t(ubi) : ubi}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2 min-w-0 sm:col-span-2">
                <Label className="text-sm text-muted-foreground">{t("Publicado")}</Label>
                <Select value={filtroTiempo} onValueChange={setFiltroTiempo}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="todos">{t("Cualquier momento")}</SelectItem>
                    <SelectItem value="hoy">{t("Últimas 24 horas")}</SelectItem>
                    <SelectItem value="semana">{t("Última semana")}</SelectItem>
                    <SelectItem value="mes">{t("Último mes")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-2">
              <Label className="text-sm text-muted-foreground">{t("Presupuesto")}</Label>
              <RangoPrecio value={rangoPresupuesto} onChange={setRangoPresupuesto} />
            </div>

            <Button variant="outline" className="w-full bg-transparent" onClick={limpiarFiltros}>{t("Limpiar filtros")}</Button>
          </Card>
        )}

        {/* Results Count */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            <span className="font-medium text-foreground">{demandasOrdenadas.length}</span>{" "}{t("demandas encontradas")}</p>
          <Select value={ordenarPor} onValueChange={(v) => setOrdenarPor(v as typeof ordenarPor)}>
            <SelectTrigger className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="recientes">{t("Más recientes")}</SelectItem>
              <SelectItem value="antiguos">{t("Más antiguos")}</SelectItem>
              <SelectItem value="presupuesto-alto">{t("Mayor presupuesto")}</SelectItem>
              <SelectItem value="presupuesto-bajo">{t("Menor presupuesto")}</SelectItem>
              <SelectItem value="menos-ofertas">{t("Menos ofertas")}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {(pendientes.length > 0 || soloNovedades) && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant={soloNovedades ? "default" : "outline"} size="sm" aria-pressed={soloNovedades} onClick={() => setSoloNovedades(!soloNovedades)}>
              <Bell className="mr-1.5 h-4 w-4" />{t("Solo con novedades")}
              <span className="ml-1.5">({demandas.filter((demanda) => paraEntidad({ solicitudId: demanda.id }).length > 0).length})</span>
            </Button>
            <p className="text-xs text-muted-foreground">{t("Las tarjetas resaltadas muestran qué ha cambiado en cada solicitud.")}</p>
          </div>
        )}

        {/* Loading State */}
        {loading && (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          </div>
        )}

        {/* Demandas List */}
        {!loading && (
          <div className="space-y-4">
            {demandasOrdenadas.map((demanda) => {
              const avisos = paraEntidad({ solicitudId: demanda.id })
              return (
              <Card
                key={demanda.id}
                id={`solicitud-${demanda.id}`}
                className={`group scroll-mt-28 overflow-hidden transition-all hover:shadow-lg bg-card/50 backdrop-blur-sm ${avisos.length ? "border-primary/50 ring-1 ring-primary/20" : "hover:border-primary/20"}`}
              >
                <CardContent className="p-5">
                  <AvisosTarjeta avisos={avisos} onMarcarLeidas={marcarLeidas} />
                  <div className="flex flex-col md:flex-row gap-4">
                    {/* Main Content */}
                    <div className="min-w-0 flex-1 space-y-3">
                      {/* Header */}
                      <div className="flex flex-col items-start justify-between gap-3 sm:flex-row">
                        <div className="flex-1">
                          <div className="flex flex-wrap items-center gap-2 mb-1">
                            <Badge variant="outline" className="text-xs font-normal">
                              {t(demanda.categoria?.nombre || "")}
                            </Badge>
                            <PlazoNecesidad valor={demanda.urgencia} fecha={demanda.fecha_necesaria} />
                          </div>
                          <h3 className="font-semibold text-lg group-hover:text-primary transition-colors">
                            {demanda.titulo}
                          </h3>
                        </div>
                        <div className="text-left sm:text-right shrink-0">
                          <p className="text-xs text-muted-foreground">{t("Presupuesto")}</p>
                          <p className="font-bold text-lg text-primary">
                            {formatearRangoPresupuesto(demanda.presupuesto_min, demanda.presupuesto_max, idioma)}
                          </p>
                        </div>
                      </div>

                      {/* Description */}
                      <p className="text-sm text-muted-foreground line-clamp-2">{demanda.descripcion}</p>
                      <HitosSolicitud solicitud={demanda} />
                      {Array.isArray(demanda.archivos) && demanda.archivos.length > 0 && (
                        <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">
                          <Paperclip className="h-3 w-3" />
                          {t(demanda.archivos.length === 1 ? "{count} archivo adjunto" : "{count} archivos adjuntos", { count: demanda.archivos.length })}
                        </p>
                      )}

                      {/* Meta Info */}
                      <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                        <IdentidadEmpresa empresa={demanda.empresa} />
                        <button
                          type="button"
                          className="flex items-center gap-1.5 hover:text-primary transition-colors cursor-pointer"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleVerCliente(demanda)
                          }}
                        >
                          <Avatar className="h-5 w-5">
                            <AvatarImage src={demanda.cliente?.foto_perfil || "/placeholder.svg"} />
                            <AvatarFallback className="text-[10px]">
                              {demanda.cliente?.nombre?.charAt(0)}
                            </AvatarFallback>
                          </Avatar>
                          {/* La inicial solo si hay apellido: sin él salía
                              "Lale ." y "Daniel Cano .", con el punto suelto. */}
                          <span className="underline-offset-2 hover:underline">
                            {[demanda.cliente?.nombre, demanda.cliente?.apellido?.charAt(0) ? `${demanda.cliente.apellido.charAt(0)}.` : null]
                              .filter(Boolean)
                              .join(" ")}
                          </span>
                        </button>
                        <div className="flex items-center gap-1">
                          <MapPin className="h-3.5 w-3.5" />
                          <span>{demanda.ubicacion}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <Clock className="h-3.5 w-3.5" />
                          <span>{formatTimeAgo(demanda.created_at, t, idioma)}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <Users className="h-3.5 w-3.5" />
                          <span>
                            {demanda.total_ofertas} {demanda.total_ofertas === 1 ? t("oferta") : t("ofertas")}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="grid grid-cols-2 gap-2 md:flex md:w-32 md:flex-col shrink-0">
                      {/* En tu propia demanda no se ofrece pujar: serías cliente
                          y profesional del mismo trabajo. */}
                      {demanda.cliente_id === usuarioActualId ? (
                        <Badge
                          variant="outline"
                          className="col-span-2 flex-1 md:flex-none justify-center py-2 text-xs font-normal"
                        >{t("Es tu demanda")}</Badge>
                      ) : (
                        <>
                          <Button className="flex-1 md:flex-none" onClick={() => handleEnviarOferta(demanda)}>
                            <Send className="h-4 w-4 mr-2" />{t("Ofertar")}</Button>
                          <Button
                            variant="outline"
                            className="flex-1 md:flex-none bg-transparent"
                            disabled={contactando}
                            onClick={() => handleContactar(demanda)}
                          >
                            <MessageSquare className="h-4 w-4 mr-2" />{t("Escribir")}</Button>
                        </>
                      )}
                      <Button
                        variant="outline"
                        className="col-span-2 flex-1 md:flex-none bg-transparent"
                        onClick={() => handleVerDetalles(demanda)}
                      >
                        <Eye className="h-4 w-4 mr-2" />{t("Ver más")}</Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )})}

            {demandasFiltradas.length === 0 && !loading && (
              <Card className="p-12 text-center">
                <AlertCircle className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                <h3 className="font-semibold mb-2">{t("No se encontraron demandas")}</h3>
                <p className="text-sm text-muted-foreground">{t("Prueba a modificar los filtros o ampliar tu búsqueda")}</p>
              </Card>
            )}
          </div>
        )}
      </div>

      {/* Dialog Ver Detalles */}
      <Dialog open={dialogDetalles} onOpenChange={cambiarDialogDetalles}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <Badge variant="outline">{t(demandaSeleccionada?.categoria?.nombre || "")}</Badge>
              {demandaSeleccionada && (
                <PlazoNecesidad
                  valor={demandaSeleccionada.urgencia}
                  fecha={demandaSeleccionada.fecha_necesaria}
                />
              )}
            </div>
            <DialogTitle className="text-xl">{demandaSeleccionada?.titulo}</DialogTitle>
            <IdentidadEmpresa empresa={demandaSeleccionada?.empresa} />
          </DialogHeader>

          <div className="space-y-6">
            <AvisosTarjeta avisos={avisosDetalle} />
            <button
              type="button"
              className="w-full flex items-center gap-3 p-3 rounded-lg bg-muted/50 hover:bg-muted transition-colors cursor-pointer text-left"
              onClick={() => {
                if (demandaSeleccionada) {
                  handleVerCliente(demandaSeleccionada)
                  cambiarDialogDetalles(false)
                }
              }}
            >
              <Avatar className="h-10 w-10">
                <AvatarImage src={demandaSeleccionada?.cliente?.foto_perfil || "/placeholder.svg"} />
                <AvatarFallback>{demandaSeleccionada?.cliente?.nombre?.charAt(0)}</AvatarFallback>
              </Avatar>
              <div className="flex-1">
                <p className="font-medium">
                  {demandaSeleccionada?.cliente?.nombre} {demandaSeleccionada?.cliente?.apellido}
                </p>
                <p className="text-sm text-muted-foreground">{t("Ver perfil del cliente")}</p>
              </div>
              <div className="text-right">
                <p className="text-sm text-muted-foreground">{t("Presupuesto")}</p>
                <p className="font-bold text-primary">
                  {formatearRangoPresupuesto(demandaSeleccionada?.presupuesto_min, demandaSeleccionada?.presupuesto_max, idioma)}
                </p>
              </div>
            </button>

            <div>
              <h4 className="font-medium mb-2">{t("Descripción del proyecto")}</h4>
              <p className="text-muted-foreground">{demandaSeleccionada?.descripcion}</p>
            </div>
            {demandaSeleccionada && <HitosSolicitud solicitud={demandaSeleccionada} expandido />}

            {/* Archivos adjuntados por el cliente al publicar la demanda */}
            {Array.isArray(demandaSeleccionada?.archivos) && demandaSeleccionada.archivos.length > 0 && (
              <div>
                <h4 className="font-medium mb-2 flex items-center gap-1.5">
                  <FileText className="h-4 w-4" />{t("Archivos adjuntos (")}{demandaSeleccionada.archivos.length})
                </h4>
                <AdjuntosLista archivos={demandaSeleccionada.archivos} />
              </div>
            )}

            <div className="grid grid-cols-2 gap-4">
              <div className="flex items-center gap-2 text-sm">
                <MapPin className="h-4 w-4 text-muted-foreground" />
                <span>{demandaSeleccionada?.ubicacion}</span>
              </div>
              <div className="flex items-center gap-2 text-sm">
                <Clock className="h-4 w-4 text-muted-foreground" />
                <span>{t("Publicación:")}{" "}{demandaSeleccionada && formatTimeAgo(demandaSeleccionada.created_at, t, idioma)}</span>
              </div>
              <div className="flex items-center gap-2 text-sm">
                <Users className="h-4 w-4 text-muted-foreground" />
                <span>
                  {demandaSeleccionada?.total_ofertas}{" "}
                  {demandaSeleccionada?.total_ofertas === 1 ? t("oferta recibida") : t("ofertas recibidas")}
                </span>
              </div>
            </div>

            {/* En tu propia demanda no tiene sentido ni ofertar ni escribirte. */}
            {demandaSeleccionada?.cliente_id === usuarioActualId ? (
              <p className="text-sm text-muted-foreground text-center py-2">{t("Esta demanda la has publicado tú. Puedes gestionarla desde Mis Solicitudes.")}</p>
            ) : (
              <div className="flex gap-3">
                <Button
                  type="button"
                  className="flex-1"
                  onClick={() => {
                    cambiarDialogDetalles(false)
                    if (demandaSeleccionada) handleEnviarOferta(demandaSeleccionada)
                  }}
                >
                  <Send className="h-4 w-4 mr-2" />{t("Enviar presupuesto")}</Button>
                <Button
                  variant="outline"
                  disabled={contactando}
                  onClick={() => demandaSeleccionada && handleContactar(demandaSeleccionada)}
                >
                  <MessageSquare className="h-4 w-4 mr-2" />{t("Contactar")}</Button>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Dialog Perfil Cliente */}
      <Dialog open={dialogPerfilCliente} onOpenChange={setDialogPerfilCliente}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("Perfil del cliente")}</DialogTitle>
            <DialogDescription>{t("Información pública vinculada a sus demandas.")}</DialogDescription>
          </DialogHeader>

          {clientePerfil && clienteSeleccionado && (
            <div className="space-y-6">
              <div className="flex items-center gap-4">
                <Avatar className="h-16 w-16">
                  <AvatarImage src={clientePerfil.foto_perfil || "/placeholder.svg"} />
                  <AvatarFallback className="text-lg">
                    {clientePerfil.nombre?.[0]}{clientePerfil.apellido?.[0]}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-lg font-semibold">
                      {clientePerfil.nombre || t("Cliente")} {clientePerfil.apellido}
                    </h3>
                    {clientePerfil.cuenta_eliminada && <Badge variant="secondary">{t("Cuenta eliminada")}</Badge>}
                  </div>
                  <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <MapPin className="h-3.5 w-3.5" />
                    <span>{clientePerfil.ubicacion || t("Ubicación no indicada")}</span>
                  </div>
                  {miembroDesde && (
                    <div className="flex items-center gap-1.5 text-sm text-muted-foreground mt-0.5">
                      <Calendar className="h-3.5 w-3.5" />
                      <span>{t("Miembro desde")}{" "}{miembroDesde}</span>
                    </div>
                  )}
                </div>
              </div>

              {clientePerfil.bio && (
                <div className="rounded-lg bg-muted/50 p-4">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground mb-1">{t("Sobre el cliente")}</p>
                  <p className="text-sm whitespace-pre-wrap break-words">{clientePerfil.bio}</p>
                </div>
              )}

              <Separator />

              <div>
                <h4 className="font-medium mb-3 flex items-center gap-2">
                  <Briefcase className="h-4 w-4" />{t("Demandas abiertas (")}{demandasAbiertasCliente.length})
                </h4>
                {demandasAbiertasCliente.length > 0 ? (
                  <div className="space-y-2">
                    {demandasAbiertasCliente.slice(0, 3).map((demanda) => (
                      <button
                        key={demanda.id}
                        type="button"
                        className="w-full rounded-lg border p-3 text-left transition-colors hover:bg-muted/50"
                        onClick={() => {
                          setDemandaSeleccionada(demanda)
                          setDialogPerfilCliente(false)
                          setDialogDetalles(true)
                        }}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <p className="text-sm font-medium">{demanda.titulo}</p>
                          <Badge variant="outline" className="shrink-0 text-[10px] font-normal">
                            {t(demanda.categoria?.nombre || "Sin categoría")}
                          </Badge>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <span>{demanda.ubicacion}</span>
                          <span>{formatTimeAgo(demanda.created_at, t, idioma)}</span>
                        </div>
                      </button>
                    ))}
                    {demandasAbiertasCliente.length > 3 && (
                      <p className="text-xs text-muted-foreground">{t(demandasAbiertasCliente.length - 3 === 1 ? "Y {count} demanda más." : "Y {count} demandas más.", { count: demandasAbiertasCliente.length - 3 })}</p>
                    )}
                  </div>
                ) : (
                  <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{t("Este cliente no tiene otras demandas abiertas.")}</p>
                )}
              </div>

              <div className="rounded-lg border border-dashed p-4">
                <p className="text-sm font-medium">{t("Valoraciones como cliente")}</p>
                <p className="mt-1 text-sm text-muted-foreground">{t("No hay valoraciones públicas disponibles para este cliente.")}</p>
              </div>

              {clienteSeleccionado.demanda.cliente_id === usuarioActualId ? (
                <p className="text-center text-sm text-muted-foreground">{t("Este es tu perfil de cliente.")}</p>
              ) : (
                <Button
                  className="w-full"
                  disabled={contactando || !!clientePerfil.cuenta_eliminada}
                  onClick={() => handleContactar(clienteSeleccionado.demanda)}
                >
                  {contactando ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <MessageSquare className="mr-2 h-4 w-4" />}
                  {clientePerfil.cuenta_eliminada ? t("Cliente no disponible") : t("Escribir al cliente")}
                </Button>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Dialog Enviar Oferta */}
      <Dialog open={dialogAbierto && (!usuarioActualId || usuarioActualId === autorBorrador.current)} onOpenChange={setDialogAbierto}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("Enviar presupuesto")}</DialogTitle>
            <DialogDescription>{t("Para:")}{" "}{demandaSeleccionada?.titulo}</DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmitOferta} className="space-y-4">
            <SelectorIdentidadEmpresa value={empresaId} onChange={setEmpresaId} disabled={isSubmitting} />
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="oferta-precio">{t(modalidadPago === "hitos" ? "Precio total propuesto (€)" : "Precio propuesto (€)")}</Label>
                <Input
                  id="oferta-precio"
                  type="number"
                  min={1}
                  step="0.01"
                  value={formData.precio}
                  onChange={(e) => setFormData({ ...formData, precio: e.target.value })}
                  placeholder="0"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="oferta-duracion">{t("Tiempo estimado")}</Label>
                <div className="flex gap-2">
                  <Input
                    id="oferta-duracion"
                    type="number"
                    min={1}
                    step={1}
                    value={formData.duracion}
                    onChange={(e) => setFormData({ ...formData, duracion: e.target.value })}
                    placeholder="0"
                    className="w-20"
                    required
                  />
                  <Select
                    value={formData.unidadTiempo}
                    onValueChange={(v) => setFormData({ ...formData, unidadTiempo: v })}
                  >
                    <SelectTrigger aria-label={t("Unidad de tiempo")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="horas">{t("Horas")}</SelectItem>
                      <SelectItem value="dias">{t("Días")}</SelectItem>
                      <SelectItem value="semanas">{t("Semanas")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>

            <div className="space-y-4 rounded-xl border p-3">
              <p className="text-xs text-muted-foreground">{t("Preferencia del cliente")}: <strong>{t(demandaSeleccionada?.modalidad_pago === "hitos" ? "Por hitos" : "Pago único")}</strong></p>
              {modalidadPago === "hitos" && demandaSeleccionada?.modalidad_pago === "hitos" && Number(demandaSeleccionada.presupuesto_max) > 0 &&
                <p className="text-sm">{t("Máximo indicado por el cliente")} <strong>{formatearPrecio(Number(demandaSeleccionada.presupuesto_max), idioma)}</strong></p>}
              <ModalidadPagoSelector value={modalidadPago} onChange={value => { setModalidadPago(value); if (value === "hitos" && !hitos.length) setHitos([nuevoHito(), nuevoHito()]) }} disabled={isSubmitting} />
              {modalidadPago !== (demandaSeleccionada?.modalidad_pago ?? "unico") && <p className="text-xs text-amber-700 dark:text-amber-400">{t("Propones otra modalidad. El cliente deberá aceptarla expresamente.")}</p>}
              {modalidadPago === "hitos" && <PlanHitosEditor value={hitos} onChange={setHitos} totalCentimos={Math.round(Number(formData.precio) * 100) || 0} fechaFinal={fechaFinal} disabled={isSubmitting} error={errorPlan} />}
            </div>

            <div className="space-y-2">
              <Label htmlFor="oferta-materiales">{t("Incluye materiales")}</Label>
              <Select value={formData.materiales} onValueChange={(v) => setFormData({ ...formData, materiales: v })}>
                <SelectTrigger id="oferta-materiales">
                  <SelectValue placeholder={t("Seleccionar")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="si">{t("Sí, incluido en el precio")}</SelectItem>
                  <SelectItem value="no">{t("No, solo mano de obra")}</SelectItem>
                  <SelectItem value="parcial">{t("Parcialmente incluidos")}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="oferta-descripcion">{t("Descripción de tu propuesta")}</Label>
              <Textarea
                id="oferta-descripcion"
                value={formData.descripcion}
                onChange={(e) => setFormData({ ...formData, descripcion: e.target.value })}
                placeholder={t("Describe tu experiencia, cómo abordarías el trabajo, disponibilidad...")}
                rows={4}
                required
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="file-upload">{t("Archivos adjuntos (opcional)")}</Label>
              <div className="flex flex-wrap gap-2">
                {adjuntosPendientes.map((nombre, i) => <Badge key={`pendiente-${i}`} variant="outline">{nombre} <button type="button" aria-label={`${t("Quitar archivo")}: ${nombre}`} onClick={() => setAdjuntosPendientes(actuales => actuales.filter((_, j) => j !== i))}><X className="h-3 w-3" /></button></Badge>)}
                {attachedFiles.map((file, i) => (
                  <Badge key={i} variant="secondary" className="gap-1">
                    {file.name}
                    <button type="button" aria-label={`${t("Quitar archivo")}: ${file.name}`} onClick={() => setAttachedFiles(attachedFiles.filter((_, j) => j !== i))}>
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => document.getElementById("file-upload")?.click()}
                >
                  <Paperclip className="h-4 w-4 mr-1" />{t("Adjuntar")}</Button>
                <input id="file-upload" type="file" multiple className="hidden" onChange={handleFileChange} />
              </div>
            </div>

            {/* Garantía de cobro: la plataforma retiene el pago del cliente. */}
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
              <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4" />{" "}{t("Cobro protegido")}</p>
              <p className="text-sm text-muted-foreground mt-1">{t("Si el cliente acepta tu oferta, tendrá que pagar antes de que empieces. El dinero quedará protegido durante el trabajo. Cuando entregues el servicio y el cliente confirme que todo está correcto, Diime liberará tu pago.")}</p>
            </div>

            {/* Aceptación explícita de los gastos de servicio: obligatoria en
                cada oferta antes de poder enviarla al cliente. */}
            <label className="flex items-start gap-3 rounded-lg border border-border bg-muted/30 p-3 cursor-pointer">
              <Checkbox
                checked={aceptaGastos}
                onCheckedChange={(v) => setAceptaGastos(v === true)}
                className="mt-0.5"
              />
              <span className="text-sm text-muted-foreground">{t("Acepto los gastos de servicio de Diime (")}{PLATFORM_CONFIG.comisionProveedorPorcentaje}{t("% del precio, mín.")}{" "}{formatearPrecio(PLATFORM_CONFIG.comision_minima, idioma)}{t("; IVA del")}{" "}
                {PLATFORM_CONFIG.ivaDiimePorcentaje}{t("% incluido). Mi oferta es un precio final y soy responsable de facturar y declarar los impuestos de mi servicio.")}{" "}
                {Number.parseFloat(formData.precio) > 0 && (
                  <>{t("Si el cliente acepta esta oferta de")}{" "}{formatearPrecio(Number.parseFloat(formData.precio), idioma)},{" "}
                    <span className="font-medium text-foreground">{t("recibiré")}{" "}{formatearPrecio(calcularPagoProveedor(Number.parseFloat(formData.precio)).pagoNeto, idioma)}{" "}{t("netos")}</span>
                    .
                  </>
                )}
              </span>
            </label>

            <div className="flex gap-3 pt-2">
              <Button
                type="button"
                variant="outline"
                className="flex-1 bg-transparent"
                onClick={() => setDialogAbierto(false)}
              >{t("Cancelar")}</Button>
              <Button type="submit" className="flex-1" disabled={isSubmitting || !aceptaGastos}>
                {isSubmitting && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}{t("Enviar presupuesto")}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
