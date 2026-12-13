"use client"

import { SelectorIdentidadEmpresa } from "@/components/selector-identidad-empresa"
import { useT } from "@/components/idioma-provider"

import type React from "react"
import { useEffect, useRef, useState } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm } from "react-hook-form"
import { isAuthRetryableFetchError } from "@supabase/supabase-js"
import * as z from "zod"
import { Button } from "@/components/ui/button"
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Card, CardContent } from "@/components/ui/card"
import { toast } from "@/hooks/use-toast"
import { Send, Paperclip, X, MapPin, Euro, Clock } from "lucide-react"
import { uploadFile } from "@/lib/upload-helpers"
import { crearSolicitud, obtenerSolicitudEnviada } from "@/app/actions/solicitudes"
import { useRouter } from "next/navigation"
import { SelectCategoriaJerarquico } from "@/components/select-categoria-jerarquico"
import { SelectorFechaSolicitud } from "@/components/selector-fecha-solicitud"
import { RangoPrecio } from "@/components/rango-precio"
import { PRECIO_MAX } from "@/lib/precios"
import {
  esFechaISOValida,
  fechaHoyEnEspana,
  OPCION_FECHA_EXACTA,
  urgenciaParaFecha,
  URGENCIAS,
} from "@/lib/urgencias"
import { PROVINCIAS_ES } from "@/lib/provincias"
import { createClient } from "@/lib/supabase/client"
import { SolicitudServicioAcceso } from "@/components/solicitud-servicio-acceso"
import { ModalidadPagoSelector, PlanHitosEditor, nuevoHito } from "@/components/hitos/plan-hitos-editor"
import { presupuestoHitosEnCentimos, validarPresupuestoHitos } from "@/lib/hitos"
import { hitosBorradorSchema } from "@/lib/hitos-borrador-ui"
import {
  almacenBorradorSolicitud, borrarBorradorSolicitud, guardarBorradorSolicitud, leerBorradorSolicitud,
  huellaAdjuntoSolicitud, guardarReferenciaAdjuntoSolicitud, recuperarReferenciaAdjuntoSolicitud,
  type SubidaBorradorSolicitud,
} from "@/lib/borrador-solicitud"

class PublicacionRechazada extends Error {}

const crearFormSchema = (t: ReturnType<typeof useT>) => z
  .object({
    category: z.string().min(1, { message: t("Selecciona una categoría") }),
    title: z.string().min(5, { message: t("Mínimo 5 caracteres") }),
    description: z.string().min(20, { message: t("Mínimo 20 caracteres") }),
    location: z.string().min(2, { message: t("Ingresa tu ubicación") }),
    // Rango de presupuesto [min, max] entre 0 y 100k.
    budget: z.tuple([z.number(), z.number()]),
    presupuestoHitos: z.string().max(16),
    urgency: z.string().min(1, { message: t("Indica la urgencia") }),
    neededDate: z.string(),
    modalidadPago: z.enum(["unico", "hitos"]),
    hitos: hitosBorradorSchema,
  })
  .superRefine((values, ctx) => {
    if (values.modalidadPago === "hitos") {
      const total = presupuestoHitosEnCentimos(values.presupuestoHitos)
      const fechaFinal = values.urgency === OPCION_FECHA_EXACTA ? values.neededDate : null
      const error = validarPresupuestoHitos(values.hitos, total, fechaFinal)
      if (error) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [total ? "hitos" : "presupuestoHitos"], message: t(error) })
    }
    if (values.urgency !== OPCION_FECHA_EXACTA) return
    if (!esFechaISOValida(values.neededDate)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["neededDate"], message: t("Selecciona una fecha") })
    } else if (values.neededDate < fechaHoyEnEspana()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["neededDate"],
        message: t("La fecha no puede estar en el pasado"),
      })
    }
  })

const provincias = PROVINCIAS_ES.map((provincia) => ({ provincia }))

interface Props {
  embedded?: boolean
  usuarioId: string
}

const SolicitudServicioForm = ({ embedded = false, usuarioId }: Props) => {
  const t = useT()

  const [sesionVigente, setSesionVigente] = useState(true)
  const [empresaId, setEmpresaId] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [attachedFiles, setAttachedFiles] = useState<File[]>([])
  const [borradorPreparado, setBorradorPreparado] = useState(false)
  const [borradorRecuperado, setBorradorRecuperado] = useState(false)
  const [adjuntosPendientes, setAdjuntosPendientes] = useState<string[]>([])
  const publicado = useRef(false)
  const enviando = useRef(false)
  const envioId = useRef<string | undefined>(undefined)
  const hitosIniciados = useRef(false)
  const archivosSubidos = useRef(new Map<File, string>())
  const referenciasSubidas = useRef<SubidaBorradorSolicitud[]>([])
  const router = useRouter()

  useEffect(() => {
    const supabase = createClient()
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_evento, session) => {
      if (!session?.user || session.user.is_anonymous || session.user.id !== usuarioId) {
        // Se desmontan los campos al cerrar sesión o cambiar de cuenta. Solo
        // una nueva comprobación del servidor puede volver a abrirlos.
        setSesionVigente(false)
        router.refresh()
      }
    })
    return () => subscription.unsubscribe()
  }, [router, usuarioId])

  const formSchema = crearFormSchema(t)
  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      category: "",
      title: "",
      description: "",
      location: "",
      budget: [0, PRECIO_MAX],
      presupuestoHitos: "",
      urgency: "",
      neededDate: "",
      modalidadPago: "unico",
      hitos: [],
    },
  })

  useEffect(() => {
    // Solo se monta tras validar la sesión en el servidor. La clave incluye
    // al propietario: otra cuenta nunca recupera ni publica este borrador.
    const borrador = leerBorradorSolicitud(almacenBorradorSolicitud(), usuarioId)
    envioId.current = borrador?.envioId ?? crypto.randomUUID()
    referenciasSubidas.current = borrador?.subidas ?? []
    if (borrador) {
      const valores = borrador.valores
      const maximoAnterior = valores.budget[1]
      const maximoExplicitoAnterior = valores.modalidadPago === "hitos" && maximoAnterior > 0 && maximoAnterior < PRECIO_MAX
      form.reset({
        ...valores,
        modalidadPago: valores.modalidadPago ?? "unico",
        presupuestoHitos: valores.presupuestoHitos ?? (maximoExplicitoAnterior ? String(maximoAnterior) : ""),
        hitos: valores.hitos ?? [],
      })
      hitosIniciados.current = valores.modalidadPago === "hitos" || !!valores.hitos?.length || !!valores.presupuestoHitos
      setEmpresaId(borrador.empresaId)
      setAdjuntosPendientes(borrador.adjuntos)
      setBorradorRecuperado(true)
    }
    setBorradorPreparado(true)
  }, [form, usuarioId])

  useEffect(() => {
    if (!borradorPreparado || publicado.current) return
    const guardar = () => {
      if (publicado.current) return
      guardarBorradorSolicitud(almacenBorradorSolicitud(), {
        usuarioId, valores: form.getValues(), empresaId, envioId: envioId.current,
        adjuntos: [...adjuntosPendientes, ...attachedFiles.map(file => file.name)],
        subidas: referenciasSubidas.current,
      })
    }
    guardar()
    const subscription = form.watch(guardar)
    return () => subscription.unsubscribe()
  }, [form, usuarioId, empresaId, attachedFiles, adjuntosPendientes, borradorPreparado])

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      const nuevos = Array.from(e.target.files)
      setAttachedFiles((prev) => [...prev, ...nuevos])
      setAdjuntosPendientes((prev) => {
        const pendientes = [...prev]
        for (const file of nuevos) {
          const index = pendientes.indexOf(file.name)
          if (index >= 0) pendientes.splice(index, 1)
        }
        return pendientes
      })
    }
  }

  const removeFile = (index: number) => {
    setAttachedFiles((prev) => prev.filter((_, i) => i !== index))
  }

  async function onSubmit(values: z.infer<typeof formSchema>) {
    // Los File no sobreviven a una navegación. Nunca publicar silenciosamente
    // sin los adjuntos que el usuario había seleccionado.
    if (!borradorPreparado || enviando.current || publicado.current) return
    enviando.current = true
    setIsSubmitting(true)
    try {
      // La sesión puede caducar mientras se rellena el formulario: comprobarla
      // antes de subir cualquier archivo, además del control en crearSolicitud.
      const { data: { user }, error } = await createClient().auth.getUser()
      // Un fallo de red no invalida la sesión. Mantener el formulario y dejar
      // que el aviso recuperable permita reintentar cuando vuelva la conexión.
      if (error && isAuthRetryableFetchError(error)) throw error
      if (error || !user || user.is_anonymous || user.id !== usuarioId) {
        setSesionVigente(false)
        router.refresh()
        return
      }
      // Recover a committed request before uploading again after a lost reply.
      let result: Awaited<ReturnType<typeof crearSolicitud>> | Awaited<ReturnType<typeof obtenerSolicitudEnviada>> = await obtenerSolicitudEnviada(envioId.current!)
      if (result.error) throw new PublicacionRechazada(result.error)
      if (!result.data) {
        if (adjuntosPendientes.length) {
          toast({ title: t("Faltan los archivos del borrador"), description: t("Vuelve a adjuntarlos o descártalos antes de publicar. No hemos creado una nueva solicitud."), variant: "destructive" })
          return
        }
        const uploadResults = await Promise.all(attachedFiles.map(async (file) => {
          const existente = archivosSubidos.current.get(file)
          if (existente) return { url: existente }
          const sha256 = await huellaAdjuntoSolicitud(file)
          const contextoSubida = { usuarioId, envioId: envioId.current!, origen: process.env.NEXT_PUBLIC_SITE_URL || (typeof window !== "undefined" ? window.location.origin : "") }
          const recuperado = sha256 ? recuperarReferenciaAdjuntoSolicitud(referenciasSubidas.current, contextoSubida, file, sha256) : null
          if (recuperado) {
            archivosSubidos.current.set(file, recuperado)
            return { url: recuperado }
          }
          const subido = await uploadFile(file)
          if (subido) {
            archivosSubidos.current.set(file, subido.url)
            const referencia = sha256 ? guardarReferenciaAdjuntoSolicitud(contextoSubida, file, sha256, subido.url) : null
            if (referencia) {
              referenciasSubidas.current = [...referenciasSubidas.current.filter((previa) => previa.url !== referencia.url), referencia].slice(-100)
              // Persist before publication: an expired session can unmount the form.
              // Only internal private references are saved, never upload credentials.
              guardarBorradorSolicitud(almacenBorradorSolicitud(), {
                usuarioId, valores: values, empresaId, envioId: envioId.current,
                adjuntos: [...adjuntosPendientes, ...attachedFiles.map((adjunto) => adjunto.name)],
                subidas: referenciasSubidas.current,
              })
            }
          }
          return subido
        }))
        // Si falla una subida no se publica la demanda: los profesionales verían
        // una demanda sin las fotos que creías haber adjuntado.
        const archivosFallidos = attachedFiles.filter((_, index) => uploadResults[index] === null).map((file) => file.name)
        if (archivosFallidos.length) {
          toast({
            title: t("No se pudieron subir los archivos"),
            description: t("Tu demanda no se ha publicado. No se pudieron subir: {archivos}. Inténtalo de nuevo o quita esos adjuntos.", { archivos: archivosFallidos.join(", ") }),
            variant: "destructive",
          })
          setIsSubmitting(false)
          return
        }
        const successfulUploads = uploadResults.map((r) => r!.url)

        const [presMin, presMax] = values.budget
        const rangoSinElegir = presMin <= 0 && presMax >= PRECIO_MAX
        const fechaNecesaria = values.urgency === OPCION_FECHA_EXACTA ? values.neededDate : undefined
        result = await crearSolicitud({
          idempotency_key: envioId.current,
          empresa_id: empresaId,
          categoria_id: values.category,
          titulo: values.title,
          descripcion: values.description,
          ubicacion: values.location,
          presupuesto_min: values.modalidadPago === "unico" && presMin > 0 ? presMin : undefined,
          presupuesto_max: values.modalidadPago === "hitos"
            ? presupuestoHitosEnCentimos(values.presupuestoHitos) / 100
            : rangoSinElegir ? undefined : presMax,
          urgencia: fechaNecesaria ? urgenciaParaFecha(fechaNecesaria) : values.urgency,
          fecha_necesaria: fechaNecesaria,
          archivos_adjuntos: successfulUploads,
          modalidad_pago: values.modalidadPago,
          hitos_sugeridos: values.modalidadPago === "hitos" ? values.hitos : [],
        })
      }

      if (result.error) throw new PublicacionRechazada(result.error)

      publicado.current = true
      borrarBorradorSolicitud(almacenBorradorSolicitud(), usuarioId)

      toast({
        title: t("¡Proyecto publicado!"),
        description: result.reutilizado
          ? t("Tu solicitud ya se había publicado. La hemos recuperado sin crear otra; puedes revisar su contenido en Mis Solicitudes.")
          : t("Los profesionales ya pueden ver tu solicitud y enviarte ofertas."),
      })
      form.reset()
      setAttachedFiles([])
      archivosSubidos.current.clear()
      referenciasSubidas.current = []
      router.push("/mis-solicitudes")
    } catch (error) {
      toast({
        title: t("No se pudo publicar"),
        description: error instanceof PublicacionRechazada
          ? t(error.message)
          : t("No hemos recibido la confirmación. Tus datos siguen en el formulario. Vuelve a intentarlo; si la solicitud ya se publicó, la recuperaremos."),
        variant: "destructive",
      })
    } finally {
      enviando.current = false
      setIsSubmitting(false)
    }
  }

  if (!sesionVigente) return <SolicitudServicioAcceso embedded={embedded} />
  // Mount Radix selects only after reset has restored their initial values.
  // Mounting an empty select first can emit an empty native change and erase
  // the restored province/date mode during hydration.
  if (!borradorPreparado) return <p role="status" className="p-6 text-center text-muted-foreground">{t("Preparando el cuestionario…")}</p>

  const modalidad = form.watch("modalidadPago")
  const etiquetaFecha = t(modalidad === "hitos" ? "Fecha final del trabajo" : "Fecha exacta")
  const totalHitos = presupuestoHitosEnCentimos(form.watch("presupuestoHitos"))
  const fechaFinal = form.watch("urgency") === OPCION_FECHA_EXACTA ? form.watch("neededDate") : null

  const formContent = (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
        {borradorRecuperado && <p role="status" className="text-sm text-muted-foreground">{t("Borrador recuperado. Revísalo antes de publicar.")}</p>}
        {adjuntosPendientes.length > 0 && <div role="alert" className="space-y-2 rounded-lg border p-3 text-sm">
          <p>{t("Vuelve a adjuntar los archivos del borrador o descártalos para continuar.")}</p>
          <ul>{adjuntosPendientes.map((nombre, i) => <li key={i}>{nombre}</li>)}</ul>
          <Button type="button" variant="outline" onClick={() => setAdjuntosPendientes([])}>{t("Descartar adjuntos anteriores")}</Button>
        </div>}
        <SelectorIdentidadEmpresa value={empresaId} onChange={setEmpresaId} disabled={isSubmitting} />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField
            control={form.control}
            name="category"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="flex items-center gap-2">
                  <Paperclip className="h-4 w-4 text-emerald-500" />{t("Tipo de Servicio")}</FormLabel>
                <FormControl>
                  <SelectCategoriaJerarquico
                    value={field.value}
                    onChange={field.onChange}
                    placeholder={t("¿Qué necesitas?")}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="location"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="flex items-center gap-2">
                  <MapPin className="h-4 w-4 text-emerald-500" />{t("Provincia donde se realizará el servicio")}</FormLabel>
                <Select onValueChange={field.onChange} value={field.value}>
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue placeholder={t("Provincia de realización del servicio")} />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {provincias.map((prov) => (
                      <SelectItem key={prov.provincia} value={`${prov.provincia}`}>
                        {prov.provincia}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        <FormField
          control={form.control}
          name="title"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("Título del Proyecto")}</FormLabel>
              <FormControl>
                <Input placeholder={t("Ej: Reforma completa de baño")} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="description"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("Descripción")}</FormLabel>
              <FormControl>
                <Textarea
                  placeholder={t("Describe el trabajo que necesitas...")}
                  className="min-h-[100px] resize-none"
                  {...field}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="urgency"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-emerald-500" />{t("¿Cuándo necesitas el trabajo?")}</FormLabel>
              <Select onValueChange={value => {
                field.onChange(value)
                if (form.formState.isSubmitted) void form.trigger("hitos")
              }} value={field.value}>
                <FormControl>
                  <SelectTrigger>
                    <SelectValue placeholder={t("¿Cuándo lo necesitas?")} />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {URGENCIAS.map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      {t(u.etiqueta)}
                    </SelectItem>
                  ))}
                  <SelectItem value={OPCION_FECHA_EXACTA}>{t("En una fecha concreta")}</SelectItem>
                </SelectContent>
              </Select>
              <FormMessage />
              {field.value === OPCION_FECHA_EXACTA && (
                <FormField
                  control={form.control}
                  name="neededDate"
                  render={({ field: dateField }) => (
                    <FormItem className="pt-2">
                      <FormLabel>{etiquetaFecha}</FormLabel>
                      <FormControl>
                        <SelectorFechaSolicitud
                          {...dateField}
                          aria-label={etiquetaFecha}
                          disabled={isSubmitting}
                          onChange={fecha => {
                            dateField.onChange(fecha)
                            if (form.formState.isSubmitted) void form.trigger("hitos")
                          }}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
            </FormItem>
          )}
        />

        <div className="space-y-4 rounded-xl border p-4">
          <ModalidadPagoSelector
            value={modalidad}
            onChange={value => {
              if (value === "hitos" && !hitosIniciados.current) {
                hitosIniciados.current = true
                form.setValue("hitos", [nuevoHito(), nuevoHito()], { shouldDirty: true })
              }
              form.setValue("modalidadPago", value, { shouldDirty: true })
              if (form.formState.isSubmitted) void form.trigger(["presupuestoHitos", "hitos"])
            }}
            disabled={isSubmitting}
            sugerencia
          />
          {modalidad === "unico" ? (
            <FormField control={form.control} name="budget" render={({ field }) => (
              <FormItem>
                <FormLabel className="flex items-center gap-2">
                  <Euro className="h-4 w-4 text-emerald-500" />{t("Presupuesto estimado")}
                </FormLabel>
                <FormControl>
                  <RangoPrecio value={field.value} onChange={field.onChange} progresivo />
                </FormControl>
                <FormMessage />
              </FormItem>
            )} />
          ) : (
            <>
              <FormField control={form.control} name="presupuestoHitos" render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("Presupuesto máximo total (€)")}</FormLabel>
                  <FormControl>
                    <Input {...field} inputMode="decimal" maxLength={16} placeholder="0,00" required
                      className="max-w-64 text-base font-semibold tabular-nums" disabled={isSubmitting}
                      onChange={event => {
                        field.onChange(event)
                        if (form.formState.isSubmitted) void form.trigger("hitos")
                      }}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="hitos" render={({ field, fieldState }) => (
                <PlanHitosEditor value={field.value} onChange={field.onChange} totalCentimos={totalHitos} fechaFinal={fechaFinal}
                  disabled={isSubmitting} sugerencia error={fieldState.error?.message}
                />
              )} />
            </>
          )}
        </div>

        {/* File attachments */}
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <input
              id="files"
              type="file"
              multiple
              accept="image/*,.pdf"
              onChange={handleFileChange}
              className="hidden"
              disabled={isSubmitting}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => document.getElementById("files")?.click()}
              disabled={isSubmitting}
            >
              <Paperclip className="w-4 h-4 mr-2" />{t("Adjuntar fotos")}</Button>
            {attachedFiles.length > 0 && (
              <span className="text-sm text-muted-foreground">{attachedFiles.length}{" "}{t("archivo(s)")}</span>
            )}
          </div>

          {attachedFiles.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {attachedFiles.map((file, index) => (
                <div key={index} className="flex items-center gap-2 px-3 py-1.5 bg-muted rounded-full text-sm">
                  <span className="truncate max-w-[150px]">{file.name}</span>
                  <button type="button" onClick={() => removeFile(index)} className="hover:text-destructive">
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <Button type="submit" className="w-full bg-emerald-600 hover:bg-emerald-700" size="lg" disabled={isSubmitting || !borradorPreparado}>
          {isSubmitting ? (
            t("Publicando...")
          ) : (
            <>
              <Send className="w-4 h-4 mr-2" />{t("Publicar Proyecto")}</>
          )}
        </Button>
      </form>
    </Form>
  )

  if (embedded) {
    return (
      // El id es el destino de "Publicar proyecto" (pie de página y banda final):
      // este formulario ES la página de publicar demanda, así que en vez de
      // llevar a otro sitio se baja hasta aquí. scroll-mt-24 deja hueco para la
      // barra superior, que es fija y si no taparía el título.
      <Card
        id="publicar-demanda"
        className="max-w-3xl mx-auto shadow-xl border-0 bg-card/80 backdrop-blur scroll-mt-24"
      >
        <CardContent className="p-6 md:p-8">{formContent}</CardContent>
      </Card>
    )
  }

  return (
    <section className="container mx-auto px-4 py-16">
      <div className="max-w-3xl mx-auto">
        <Card>
          <CardContent className="p-6">{formContent}</CardContent>
        </Card>
      </div>
    </section>
  )
}

export default SolicitudServicioForm
