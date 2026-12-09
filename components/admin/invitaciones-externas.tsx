"use client"

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { Mail, RefreshCw } from "lucide-react"
import { useT } from "@/components/idioma-provider"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import type { AccionesInvitaciones, BorradorAdmin, ContactoManual, PuestoInvitacion, ResultadoAdmin, SolicitudInvitaciones } from "@/lib/matching/admin-invitaciones"

interface Props {
  inicial: SolicitudInvitaciones[]
  hayMas: boolean
  usuarioId: string
  acciones: AccionesInvitaciones
}

type Mutar = (operacion: () => Promise<ResultadoAdmin<null>>, exito: string) => Promise<boolean>
const ESTADOS: Record<PuestoInvitacion["estado"], string> = {
  borrador: "Borrador", enviando: "Pendiente de confirmación", enviado: "Enviado", revision: "Revisar el envío", omitido: "Omitido",
}

export function InvitacionesExternas({ inicial, hayMas, usuarioId, acciones }: Props) {
  const t = useT()
  const [solicitudes, setSolicitudes] = useState(inicial)
  const [pagina, setPagina] = useState(0)
  const [siguiente, setSiguiente] = useState(hayMas)
  const [cargando, setCargando] = useState(false)
  const [error, setError] = useState("")
  const [aviso, setAviso] = useState("")
  const [generando, setGenerando] = useState<Set<string>>(new Set())
  const [fallosIA, setFallosIA] = useState<Record<string, string>>({})
  const paginaActual = useRef(0)
  const solicitudLectura = useRef(0)
  const intentados = useRef(new Set<string>())
  const activos = useRef(new Set<string>())

  const cargar = useCallback(async (n: number) => {
    const revision = ++solicitudLectura.current
    setCargando(true)
    try {
      const resultado = await acciones.listar(n, usuarioId)
      if (revision !== solicitudLectura.current) return
      if (!resultado.ok) {
        setError(resultado.error)
        if (resultado.codigo === "NO_AUTENTICADO" || resultado.codigo === "SIN_PERMISO") {
          setSolicitudes([]); setSiguiente(false); setAviso("")
        }
        return
      }
      paginaActual.current = n
      setSolicitudes(resultado.data.solicitudes)
      setSiguiente(resultado.data.hayMas)
      setPagina(n)
    } catch { if (revision === solicitudLectura.current) setError("No se pudieron cargar las invitaciones.") }
    finally { if (revision === solicitudLectura.current) setCargando(false) }
  }, [acciones, usuarioId])

  const mutar: Mutar = async (operacion, exito) => {
    setError(""); setAviso("")
    try {
      const resultado = await operacion()
      if (!resultado.ok) {
        setError(resultado.error)
        if (resultado.codigo) await cargar(paginaActual.current)
        return false
      }
      setAviso(exito)
      await cargar(paginaActual.current)
      return true
    } catch {
      setError("No se pudo completar la operación. Vuelve a intentarlo.")
      await cargar(paginaActual.current)
      return false
    }
  }

  const generar = useCallback(async (solicitudId: string, puesto: PuestoInvitacion) => {
    if (activos.current.has(puesto.id)) return
    const clave = puesto.id + ":" + puesto.version
    intentados.current.add(clave)
    activos.current.add(puesto.id)
    setGenerando(new Set(activos.current))
    setFallosIA(previo => ({ ...previo, [clave]: "" }))
    try {
      const resultado = await acciones.generar({ solicitudId, destinoId: puesto.id, version: puesto.version }, usuarioId)
      if (!resultado.ok) setFallosIA(previo => ({ ...previo, [clave]: resultado.error }))
      if (resultado.ok || resultado.codigo) await cargar(paginaActual.current)
    } catch {
      setFallosIA(previo => ({ ...previo, [clave]: "La IA no ha preparado el borrador. Puedes reintentarlo o escribir el correo." }))
    } finally {
      activos.current.delete(puesto.id)
      setGenerando(new Set(activos.current))
    }
  }, [acciones, usuarioId, cargar])

  useEffect(() => {
    for (const solicitud of solicitudes) {
      for (const puesto of solicitud.puestos) {
        if (activos.current.size >= 2) return
        if (puesto.estado === "borrador" && !puesto.asunto && !puesto.cuerpo && !intentados.current.has(puesto.id + ":" + puesto.version)) {
          void generar(solicitud.id, puesto)
        }
      }
    }
  }, [solicitudes, generando, generar])

  return <section className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">{t("Invitaciones externas")}</h1>
      <Button variant="outline" disabled={cargando} onClick={() => { setError(""); void cargar(pagina) }}>
        <RefreshCw className={cargando ? "size-4 animate-spin" : "size-4"} />{t("Actualizar")}
      </Button>
    </header>
    {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
    {aviso && <p role="status" className="text-sm text-muted-foreground">{t(aviso)}</p>}
    {solicitudes.length === 0 && !error && <p className="rounded-xl border border-dashed p-6 text-muted-foreground">{t("No hay solicitudes pendientes en esta página.")}</p>}
    {solicitudes.map(s => {
      const libres = Math.max(0, 3 - s.cubiertos - s.reservados)
      return <article key={s.id} className="min-w-0 space-y-5 rounded-xl border bg-card p-4 sm:p-6">
        <header className="space-y-1">
          <h2 className="break-words text-xl font-semibold">{s.titulo}</h2>
          <p className="text-sm text-muted-foreground">{[t(s.categoria), s.ubicacion].filter(Boolean).join(" · ")}</p>
          <p className="text-sm font-medium">{t("{avisados} de 3 proveedores avisados", { avisados: s.avisados })}</p>
          {s.ofertantes > 0 && <p className="text-sm text-muted-foreground">{t("Proveedores que ya han presentado oferta: {cantidad}", { cantidad: s.ofertantes })}</p>}
        </header>
        {s.puestos.map(p => <CorreoInvitacion key={p.id} solicitudId={s.id} puesto={p} usuarioId={usuarioId}
          acciones={acciones} mutar={mutar} generando={generando.has(p.id)} falloIA={fallosIA[p.id + ":" + p.version]}
          reintentarIA={() => void generar(s.id, p)} />)}
        {libres > 0 && <div className="space-y-3 rounded-lg border border-dashed p-4">
          <p className="font-medium">{libres === 1 ? t("1 plaza sin candidato") : t("{cantidad} plazas sin candidato", { cantidad: libres })}</p>
          <AgregarContacto onAgregar={contacto => mutar(() => acciones.agregar(s.id, contacto, usuarioId), "Contacto añadido.")} />
        </div>}
      </article>
    })}
    {(pagina > 0 || siguiente) && <nav aria-label={t("Páginas de invitaciones")} className="flex justify-between gap-3">
      <Button variant="outline" disabled={cargando || pagina === 0} onClick={() => { setError(""); void cargar(pagina - 1) }}>{t("Anterior")}</Button>
      <Button variant="outline" disabled={cargando || !siguiente} onClick={() => { setError(""); void cargar(pagina + 1) }}>{t("Siguiente")}</Button>
    </nav>}
  </section>
}

function CorreoInvitacion({ solicitudId, puesto, usuarioId, acciones, mutar, generando, falloIA, reintentarIA }: {
  solicitudId: string; puesto: PuestoInvitacion; usuarioId: string; acciones: AccionesInvitaciones; mutar: Mutar
  generando: boolean; falloIA?: string; reintentarIA: () => void
}) {
  const t = useT()
  const [base, setBase] = useState(puesto)
  const [texto, setTexto] = useState<BorradorAdmin>({ asunto: puesto.asunto, cuerpo: puesto.cuerpo })
  const [ocupado, setOcupado] = useState(false)
  const bloqueo = useRef(false)
  const modificado = texto.asunto !== base.asunto || texto.cuerpo !== base.cuerpo
  const coincide = texto.asunto === puesto.asunto && texto.cuerpo === puesto.cuerpo
  const desfasado = base.version !== puesto.version && modificado && !coincide && puesto.estado === "borrador"
  useEffect(() => {
    if (base.version !== puesto.version && (!modificado || coincide || puesto.estado !== "borrador")) {
      setBase(puesto); setTexto({ asunto: puesto.asunto, cuerpo: puesto.cuerpo })
    }
  }, [base.version, modificado, coincide, puesto])
  const editable = puesto.estado === "borrador" && !generando && !ocupado && !desfasado
  const reenvio = puesto.estado === "enviando" && puesto.reintentable
  const correo = puesto.estado === "borrador" ? texto : { asunto: puesto.asunto, cuerpo: puesto.cuerpo }
  const completos = correo.asunto.trim().length >= 5 && correo.cuerpo.trim().length >= 30

  async function ejecutar(enviar: boolean) {
    if (bloqueo.current || (!editable && !(enviar && reenvio))) return
    bloqueo.current = true; setOcupado(true)
    try {
      const destino = { solicitudId, destinoId: puesto.id, version: puesto.version }
      if (enviar) await mutar(() => acciones.enviar(destino, correo, usuarioId), "Correo enviado.")
      else await mutar(() => acciones.guardar(destino, texto, usuarioId), "Borrador guardado.")
    } finally { bloqueo.current = false; setOcupado(false) }
  }

  return <section aria-label={puesto.email} className="min-w-0 space-y-4 rounded-lg border p-4">
    <header className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0"><h3 className="break-words font-semibold">{puesto.nombre || puesto.email}</h3>
        <p className="break-all text-sm text-muted-foreground">{puesto.email}</p>
      </div>
      <span className="rounded-md bg-muted px-2 py-1 text-xs">{t(ESTADOS[puesto.estado])}</span>
    </header>
    {puesto.fuenteUrl?.startsWith("https://") && <a className="inline-block text-sm text-primary underline" href={puesto.fuenteUrl} target="_blank" rel="noopener noreferrer">{t("Ver fuente del contacto")}</a>}
    {puesto.evidencia && <details className="text-sm"><summary className="cursor-pointer">{t("Por qué encaja este proveedor")}</summary><p className="mt-1 whitespace-pre-line break-words text-muted-foreground">{puesto.evidencia}</p></details>}
    {generando && <p role="status" className="text-sm">{t("Preparando borrador…")}</p>}
    {falloIA && !generando && puesto.estado === "borrador" && !puesto.asunto && !puesto.cuerpo && <div className="space-y-2"><p role="alert" className="text-sm text-destructive">{t(falloIA)}</p>
      {!modificado && <Button variant="outline" size="sm" onClick={reintentarIA}>{t("Reintentar redacción")}</Button>}
    </div>}
    {desfasado && <div className="space-y-2"><p role="alert" className="text-sm">{t("El borrador guardado ha cambiado. Tus cambios siguen aquí para que puedas copiarlos.")}</p>
      <Button variant="outline" size="sm" onClick={() => { setBase(puesto); setTexto({ asunto: puesto.asunto, cuerpo: puesto.cuerpo }) }}>{t("Cargar la versión guardada")}</Button></div>}
    {puesto.estado === "borrador" && <fieldset disabled={!editable} className="space-y-3">
      <div className="space-y-1.5"><Label htmlFor={"asunto-" + puesto.id}>{t("Asunto")}</Label><Input id={"asunto-" + puesto.id} value={texto.asunto} maxLength={150} onChange={e => setTexto({ ...texto, asunto: e.target.value })} /></div>
      <div className="space-y-1.5"><Label htmlFor={"cuerpo-" + puesto.id}>{t("Cuerpo del correo")}</Label><Textarea rows={5} id={"cuerpo-" + puesto.id} value={texto.cuerpo} maxLength={3000} onChange={e => setTexto({ ...texto, cuerpo: e.target.value })} /></div>
    </fieldset>}
    {!puesto.pie && <p role="status" className="text-sm text-muted-foreground">{t("El correo no está configurado en este entorno. El borrador sigue disponible.")}</p>}
    {puesto.pie && (correo.cuerpo || puesto.estado === "borrador") && <details className="min-w-0 rounded-lg bg-muted/40 p-3 text-sm">
      <summary className="cursor-pointer font-medium">{t("Vista previa del correo")}</summary>
      <div className="mt-3 space-y-2"><p className="break-all">{t("Para")}: {puesto.email}</p><p className="break-words font-medium">{correo.asunto}</p>
        <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{correo.cuerpo + "\n\n" + puesto.pie}</p>
      </div>
    </details>}
    {(puesto.estado === "borrador" || reenvio) && <div className="flex flex-wrap gap-2">
      <Button disabled={ocupado || generando || desfasado || !completos || !puesto.pie} onClick={() => void ejecutar(true)}><Mail className="size-4" />{t(ocupado ? "Procesando…" : reenvio ? "Reintentar envío" : "Enviar correo")}</Button>
      {editable && modificado && <Button variant="outline" disabled={!completos} onClick={() => void ejecutar(false)}>{t("Guardar borrador")}</Button>}
    </div>}
    {puesto.estado === "revision" && <p className="text-sm text-muted-foreground">{t("Comprueba la entrega con el proveedor de correo antes de volver a contactar.")}</p>}
    {puesto.estado === "enviando" && !reenvio && <p className="text-sm text-muted-foreground">{t("Actualiza la lista para comprobar la entrega o la disponibilidad del reintento.")}</p>}
  </section>
}

function AgregarContacto({ onAgregar }: { onAgregar: (contacto: ContactoManual) => Promise<boolean> }) {
  const t = useT()
  const [abierto, setAbierto] = useState(false)
  const [ocupado, setOcupado] = useState(false)
  const bloqueo = useRef(false)
  async function agregar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (bloqueo.current) return
    const datos = new FormData(e.currentTarget)
    bloqueo.current = true; setOcupado(true)
    try {
      if (await onAgregar({ nombre: String(datos.get("nombre")), email: String(datos.get("email")), fuenteUrl: String(datos.get("fuenteUrl")), evidencia: String(datos.get("evidencia")) })) setAbierto(false)
    } finally { bloqueo.current = false; setOcupado(false) }
  }
  if (!abierto) return <Button variant="outline" size="sm" onClick={() => setAbierto(true)}>{t("Añadir contacto profesional")}</Button>
  return <form onSubmit={agregar} className="space-y-3">
    <fieldset disabled={ocupado} className="space-y-3">
      <label className="grid gap-1.5 text-sm">{t("Nombre profesional o de empresa")}<Input name="nombre" required maxLength={180} /></label>
      <label className="grid gap-1.5 text-sm">{t("Correo profesional")}<Input name="email" type="email" required maxLength={254} /></label>
      <label className="grid gap-1.5 text-sm">{t("Página pública donde aparece el correo")}<Input name="fuenteUrl" type="url" required maxLength={2048} /></label>
      <label className="grid gap-1.5 text-sm">{t("Servicio que ofrece en esta zona")}<Textarea name="evidencia" required maxLength={6000} rows={2} /></label>
    </fieldset>
    <div className="flex gap-2"><Button type="submit" disabled={ocupado}>{t("Añadir contacto")}</Button>
      <Button type="button" variant="ghost" disabled={ocupado} onClick={() => setAbierto(false)}>{t("Cancelar")}</Button></div>
  </form>
}
