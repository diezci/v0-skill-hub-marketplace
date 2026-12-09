"use client"

import { useEffect, useId, useRef, useState } from "react"
import { ChevronDown, Sparkles } from "lucide-react"
import { conversarSolicitud } from "@/app/actions/asistente-solicitud"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useIdioma } from "@/components/idioma-provider"
import {
  cambiosPropuestos, contextoAsistente, MAX_HISTORIAL, MAX_MENSAJE,
  type CamposAsistente, type ConversacionSolicitud, type PropuestaSolicitud,
} from "@/lib/ia/asistente-solicitud"
import { URGENCIAS } from "@/lib/urgencias"
import { formatearRangoPresupuesto } from "@/lib/utils"

const errores = {
  sesion: "Inicia sesión de nuevo para usar el asistente.",
  datos: "Revisa la longitud del mensaje, el título y la descripción.",
  contenido: "El asistente solo puede ayudar con servicios permitidos en Diime.",
  cuota: "Has alcanzado el límite de consultas de esta hora. Puedes seguir editando el formulario.",
  servicio: "El asistente no está disponible ahora. Puedes reintentar o continuar con el formulario.",
}

type Props = {
  usuarioId: string
  leer: () => CamposAsistente
  aplicar: (cambios: Partial<CamposAsistente>) => void
  disabled: boolean
}

export function AsistenteSolicitud({ leer, aplicar, disabled, usuarioId }: Props) {
  const { t, idioma } = useIdioma()
  const id = useId()
  const [mensajes, setMensajes] = useState<ConversacionSolicitud>([])
  const [texto, setTexto] = useState("")
  const [esperando, setEsperando] = useState(false)
  const [error, setError] = useState("")
  const [aviso, setAviso] = useState("")
  const [propuesta, setPropuesta] = useState<PropuestaSolicitud | null>(null)
  const historial = useRef<HTMLOListElement>(null)
  const procesando = useRef(false)
  const borradorAlConsultar = useRef("")

  useEffect(() => {
    if (historial.current) historial.current.scrollTop = historial.current.scrollHeight
  }, [mensajes.length])

  async function enviar(event: React.FormEvent) {
    event.preventDefault()
    const mensaje = texto.trim()
    if (procesando.current || disabled || !mensaje) return
    procesando.current = true
    setEsperando(true)
    setError("")
    setAviso("")
    try {
      const formulario = contextoAsistente(leer())
      const instantanea = JSON.stringify(formulario)
      const respuesta = await conversarSolicitud({
        mensaje, idioma, formulario, historial: mensajes.slice(-MAX_HISTORIAL),
        anterior: borradorAlConsultar.current === instantanea ? propuesta : null,
      }, usuarioId)
      if (respuesta.error) {
        setError(errores[respuesta.error])
        return
      }
      borradorAlConsultar.current = instantanea
      setMensajes((previos) => [...previos, { rol: "cliente", texto: mensaje }, { rol: "asistente", texto: respuesta.data.mensaje }])
      setTexto("")
      setPropuesta(respuesta.data.propuesta)
    } catch {
      setError(errores.servicio)
    } finally {
      procesando.current = false
      setEsperando(false)
    }
  }

  function aceptar() {
    if (!propuesta || procesando.current || disabled) return
    if (borradorAlConsultar.current !== JSON.stringify(contextoAsistente(leer()))) {
      setError("El formulario ha cambiado. Pide una nueva propuesta con tus últimos cambios.")
      return
    }
    aplicar(cambiosPropuestos(propuesta))
    setPropuesta(null)
    setError("")
    setAviso("Propuesta aplicada. Revisa los campos antes de publicar.")
  }

  const hayCambios = propuesta && Object.keys(cambiosPropuestos(propuesta)).length > 0
  return (
    <details className="mb-6 rounded-xl border">
      <summary className="flex cursor-pointer items-center gap-2 rounded-xl p-4 font-medium focus-visible:outline-ring">
        <Sparkles aria-hidden="true" className="size-4 text-emerald-600" />
        {t("Redactar mi solicitud con IA")}
        <ChevronDown aria-hidden="true" className="ml-auto size-4" />
      </summary>
      <div className="space-y-4 border-t p-4">
        {mensajes.length > 0 && (
          <ol ref={historial} tabIndex={0} aria-label={t("Conversación con el asistente")} role="log" aria-live="polite" className="max-h-64 space-y-3 overflow-y-auto text-sm">
            {mensajes.map((turno, index) => (
              <li key={index} className="whitespace-pre-wrap break-words">
                <strong className="block">{turno.rol === "cliente" ? t("Tú") : t("Asistente")}</strong>
                {turno.texto}
              </li>
            ))}
          </ol>
        )}
        {hayCambios && propuesta && (
          <div className="space-y-3 rounded-lg bg-muted p-3 text-sm">
            <h3 className="font-semibold">{t("Propuesta para tu solicitud")}</h3>
            <dl className="space-y-2 break-words">
              {[
                [t("Título del Proyecto"), propuesta.titulo], [t("Descripción"), propuesta.descripcion],
                [t("Tipo de Servicio"), propuesta.categoria && t(propuesta.categoria)],
                [t("Provincia donde se realizará el servicio"), propuesta.provincia],
                [t("Presupuesto estimado"), propuesta.maximo !== null && formatearRangoPresupuesto(propuesta.minimo, propuesta.maximo, idioma)],
                [t("¿Cuándo necesitas el trabajo?"), propuesta.fecha || (propuesta.urgencia && t(URGENCIAS.find((u) => u.id === propuesta.urgencia)!.etiqueta))],
              ].map(([etiqueta, valor]) => valor && (
                <div key={String(etiqueta)}><dt className="text-muted-foreground">{etiqueta}</dt><dd className="whitespace-pre-wrap">{valor}</dd></div>
              ))}
            </dl>
            <Button type="button" size="sm" onClick={aceptar} disabled={disabled || esperando}>{t("Aplicar al formulario")}</Button>
          </div>
        )}
        <form onSubmit={enviar} className="space-y-2">
          <label htmlFor={id} className="text-sm font-medium">{t("Cuéntame qué servicio necesitas")}</label>
          <Textarea id={id} aria-describedby={id + "-ayuda"} value={texto} onChange={(e) => setTexto(e.target.value)}
            maxLength={MAX_MENSAJE} disabled={disabled || esperando} rows={2} placeholder={t("Por ejemplo, quiero reparar una fuga de agua en Toledo.")} />
          <p id={id + "-ayuda"} className="text-xs text-muted-foreground">{t("La IA usará tu mensaje y los campos de la solicitud para proponerte un borrador.")}</p>
          <Button type="submit" variant="outline" size="sm" disabled={disabled || esperando || !texto.trim()}>{t("Enviar al asistente")}</Button>
        </form>
        <p role="status" className="empty:hidden text-sm">{esperando ? t("Preparando propuesta…") : t(aviso)}</p>
        {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
      </div>
    </details>
  )
}
