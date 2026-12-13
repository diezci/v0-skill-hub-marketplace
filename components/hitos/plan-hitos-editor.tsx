"use client"

import { useEffect, useId, useRef, useState } from "react"
import { ArrowDown, ArrowUp, ChartNoAxesColumn, Check, Columns3, LockKeyhole, Plus, Trash2 } from "lucide-react"
import { useIdioma } from "@/components/idioma-provider"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { esFechaISOValida } from "@/lib/urgencias"
import { MAX_HITOS, MIN_HITO_CENTIMOS, type HitoBorrador, type ModalidadPago } from "@/lib/hitos"

const coloresHito = [
  { fondo: "bg-emerald-700", texto: "text-white" },
  { fondo: "bg-teal-300", texto: "text-teal-950" },
  { fondo: "bg-emerald-500", texto: "text-emerald-950" },
  { fondo: "bg-teal-800", texto: "text-white" },
] as const

export function nuevoHito(): HitoBorrador {
  return { id: crypto.randomUUID(), titulo: "", descripcion: "", criterio_aceptacion: "", fecha_limite: "", importe_centimos: 0 }
}

export function ModalidadPagoSelector({ value, onChange, disabled = false, sugerencia = false }: {
  value: ModalidadPago
  onChange: (value: ModalidadPago) => void
  disabled?: boolean
  sugerencia?: boolean
}) {
  const { t } = useIdioma()
  const id = useId()
  return <fieldset className="min-w-0 space-y-3" disabled={disabled}>
    <legend className="text-sm font-medium">{t(sugerencia ? "¿Cómo prefieres organizar el pago?" : "Plan de pagos")}</legend>
    <div className="grid gap-3 sm:grid-cols-2">
      {([{ value: "unico", titulo: "Pago único", texto: "Un pago antes de comenzar. Se libera al aprobar el trabajo." }, { value: "hitos", titulo: "Por hitos", texto: "Cada fase se paga antes de comenzar y se libera al aprobar su entrega." }] as const).map(opcion => <label key={opcion.value} htmlFor={`${id}-${opcion.value}`} className={cn("flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm", value === opcion.value && "border-primary bg-primary/5", disabled && "cursor-default opacity-60")}>
        <input id={`${id}-${opcion.value}`} type="radio" name={id} value={opcion.value} checked={value === opcion.value} onChange={() => onChange(opcion.value)} className="mt-1 h-4 w-4 shrink-0 accent-emerald-600" />
        <span className="min-w-0"><span className="block font-medium">{t(opcion.titulo)}</span><span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{t(opcion.texto)}</span></span>
      </label>)}
    </div>
    {sugerencia && <p className="text-xs text-muted-foreground">{t("Es una preferencia. Acordarás el plan definitivo al aceptar un presupuesto. Publicar no realiza ningún cobro.")}</p>}
  </fieldset>
}

function ImporteHito({ id, value, onChange, disabled, errorLimite }: {
  id: string
  value: number
  onChange: (value: number) => void
  disabled: boolean
  errorLimite?: string
}) {
  const { t, idioma } = useIdioma()
  const input = useRef<HTMLInputElement>(null)
  const [edicion, setEdicion] = useState<{ texto: string; centimos: number } | null>(null)
  const importeFormateado = value > 0 ? (value / 100).toLocaleString(idioma === "es" ? "es-ES" : "en-IE", {
    useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2,
  }) : ""
  const texto = edicion?.centimos === value ? edicion.texto : importeFormateado
  const menorQueMinimo = value < MIN_HITO_CENTIMOS
  useEffect(() => {
    input.current?.setCustomValidity(errorLimite || (menorQueMinimo ? t("Cada hito debe tener un importe mínimo de 0,50 €.") : ""))
  }, [errorLimite, menorQueMinimo, t])
  return <div className="space-y-1"><Input ref={input} id={id} inputMode="decimal" value={texto} disabled={disabled} placeholder="0,00" required aria-invalid={!!errorLimite || (!!texto && menorQueMinimo) || undefined} aria-describedby={`${id}-ayuda`} pattern="[0-9]+([.,][0-9]{1,2})?" onChange={event => {
    const raw = event.target.value
    const centimos = Math.round(Number(raw.replace(",", ".")) * 100)
    const importe = !raw ? 0 : /^\d+([.,]\d{0,2})?$/.test(raw) && Number.isSafeInteger(centimos) ? centimos : -1
    setEdicion({ texto: raw, centimos: importe })
    onChange(importe)
  }} onBlur={() => { if (value >= 0) setEdicion(null) }} /><p id={`${id}-ayuda`} className={cn("text-xs", errorLimite ? "text-destructive" : "text-muted-foreground")}>{errorLimite || t("Mínimo 0,50 € por hito.")}</p></div>
}

export function PlanHitosEditor({ value, onChange, totalCentimos, fechaFinal, sugerencia = false, disabled = false, bloqueados = [], error }: {
  value: HitoBorrador[]
  onChange: (hitos: HitoBorrador[]) => void
  totalCentimos?: number
  fechaFinal?: string | null
  sugerencia?: boolean
  disabled?: boolean
  bloqueados?: string[]
  error?: string | null
}) {
  const { t, idioma } = useIdioma()
  const id = useId()
  const locale = idioma === "en" ? "en-IE" : "es-ES"
  const formatoEuros = new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" })
  const formatoPorcentaje = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 })
  const formatoFecha = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
  const fechaLegible = (fecha: string) => formatoFecha.format(new Date(`${fecha}T00:00:00Z`))
  const limiteTrabajo = fechaFinal && esFechaISOValida(fechaFinal) ? fechaFinal : undefined
  const fechas = value.map(hito => esFechaISOValida(hito.fecha_limite) ? hito.fecha_limite : "")
  const moneda = (centimos: number) => formatoEuros.format(centimos / 100)
  const total = totalCentimos && Number.isSafeInteger(totalCentimos) && totalCentimos > 0 ? totalCentimos : 0
  const suma = value.reduce((total, hito) => total + Math.max(0, hito.importe_centimos), 0)
  const saldo = total - suma
  const editables = value.filter(hito => !bloqueados.includes(hito.id))
  const importeBloqueado = value.reduce((suma, hito) => suma + (bloqueados.includes(hito.id) ? hito.importe_centimos : 0), 0)
  const disponibleParaRepartir = total - importeBloqueado
  const alcanzaMinimo = disponibleParaRepartir >= editables.length * MIN_HITO_CENTIMOS
  const puedeRepartir = total > 0 && editables.length > 0 && alcanzaMinimo
  const repartirPorIgual = () => {
    if (!puedeRepartir || disabled) return
    const base = Math.floor(disponibleParaRepartir / editables.length)
    let sobrantes = disponibleParaRepartir % editables.length
    onChange(value.map(hito => {
      if (bloqueados.includes(hito.id)) return hito
      const importe = base + (sobrantes > 0 ? 1 : 0)
      if (sobrantes > 0) sobrantes--
      return { ...hito, importe_centimos: importe }
    }))
  }
  const cambiar = (indice: number, campos: Partial<HitoBorrador>) => onChange(value.map((hito, i) => i === indice ? { ...hito, ...campos } : hito))
  const mover = (indice: number, delta: number) => {
    const siguiente = [...value]
    ;[siguiente[indice], siguiente[indice + delta]] = [siguiente[indice + delta], siguiente[indice]]
    onChange(siguiente)
  }
  return <div className="min-w-0 space-y-4">
    <section aria-labelledby={`${id}-reparto`} className="min-w-0 space-y-3 rounded-xl border bg-muted/25 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`${id}-reparto`} className="flex items-center gap-2 text-sm font-semibold"><ChartNoAxesColumn className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />{t("Reparto del presupuesto")}</h3>
        {value.length > 0 && <Button type="button" variant="outline" size="sm" className="min-h-9 hover:bg-muted hover:text-foreground" disabled={disabled || !puedeRepartir} onClick={repartirPorIgual}><Columns3 className="size-3.5" aria-hidden="true" />{t("Repartir por igual")}</Button>}
      </div>
      {total > 0 ? <>
        <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3" aria-live="polite" aria-atomic="true">
          <div className="col-span-2 sm:col-span-1"><dt className="text-xs text-muted-foreground">{t("Total a repartir")}</dt><dd className="font-semibold tabular-nums">{moneda(total)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">{t("Asignado")}</dt><dd className="font-semibold tabular-nums">{moneda(suma)}</dd></div>
          <div className={cn(saldo < 0 ? "text-destructive" : "text-emerald-700 dark:text-emerald-400")}><dt className="text-xs">{t(saldo < 0 ? "Exceso" : "Por repartir")}</dt><dd className="flex items-center gap-1 font-semibold tabular-nums">{saldo === 0 && <Check aria-hidden="true" className="size-4" />}{moneda(Math.abs(saldo))}</dd></div>
        </dl>
        <div aria-hidden="true" className="flex h-4 overflow-hidden rounded-full bg-muted ring-1 ring-inset ring-border">
          {value.map((hito, indice) => {
            if (hito.importe_centimos <= 0) return null
            const ancho = hito.importe_centimos / Math.max(total, suma) * 100
            const color = coloresHito[indice % coloresHito.length]
            return <span key={hito.id} className={cn("flex items-center justify-center overflow-hidden border-r border-background/80 text-[10px] font-semibold", color.fondo, color.texto)} style={{ width: `${ancho}%` }}>{ancho >= 10 ? indice + 1 : null}</span>
          })}
        </div>
        {value.length > 0 && <ul aria-label={t("Hitos del mismo trabajo")} className="flex flex-wrap gap-x-4 gap-y-1">
          {value.map((hito, indice) => {
            const color = coloresHito[indice % coloresHito.length]
            return <li key={hito.id} className="min-w-0 max-w-full">
              <a href={`#${id}-${hito.id}-fase`} className="flex min-h-8 items-center gap-1.5 rounded text-xs hover:underline focus-visible:outline-2 focus-visible:outline-primary">
                <span aria-hidden="true" className={cn("grid size-4 shrink-0 place-items-center rounded-full text-[10px] font-semibold", color.fondo, color.texto)}>{indice + 1}</span>
                <span className="max-w-40 truncate">{hito.titulo.trim() || t("Hito {numero}", { numero: indice + 1 })}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">{formatoPorcentaje.format(Math.max(0, hito.importe_centimos) / total)}</span>
              </a>
            </li>
          })}
        </ul>}
        {editables.length > 0 && !alcanzaMinimo && <p className="text-xs text-destructive">{t("Cada hito editable necesita al menos 0,50 € para repartir por igual.")}</p>}
      </> : <p className="text-sm text-muted-foreground">{t("Indica el presupuesto total para empezar el reparto.")}</p>}
    </section>
    <p className="text-xs leading-relaxed text-muted-foreground">{t(sugerencia ? "Reparte todo el presupuesto entre al menos dos hitos. Puedes acordar las fechas y los criterios de entrega después." : "Puedes añadir o quitar hitos y repartir el precio acordado. Cada hito necesita un importe, una fecha y un criterio de aceptación.")}</p>
    {limiteTrabajo && <p id={`${id}-plazo`} className="text-sm text-muted-foreground">
      {t("Fecha final del trabajo")} · <time className="font-medium text-foreground" dateTime={limiteTrabajo}>{fechaLegible(limiteTrabajo)}</time>
    </p>}
    <ol className="space-y-0">
      {value.map((hito, indice) => {
        const bloqueado = bloqueados.includes(hito.id)
        const campoId = `${id}-${hito.id}`
        const importe = Math.max(0, hito.importe_centimos)
        const maximoHito = Math.max(0, saldo + importe)
        const porcentaje = total > 0 ? formatoPorcentaje.format(importe / total) : null
        const fechaMin = fechas.slice(0, indice).filter(Boolean).sort().pop()
        const fechaMax = fechas.slice(indice + 1).concat(limiteTrabajo ?? "").filter(Boolean).sort()[0]
        const fecha = fechas[indice]
        let avisoFecha: string | undefined
        if (fecha && fechaMax && fecha > fechaMax) avisoFecha = t("Elige el {fecha} o una fecha anterior.", { fecha: fechaLegible(fechaMax) })
        else if (fecha && fechaMin && fecha < fechaMin) avisoFecha = t("Elige el {fecha} o una fecha posterior.", { fecha: fechaLegible(fechaMin) })
        return <li key={hito.id} id={`${campoId}-fase`} tabIndex={-1} className="relative min-w-0 scroll-mt-24 rounded-xl pb-5 pl-8 last:pb-0 focus-visible:outline-2 focus-visible:outline-primary">
          {indice < value.length - 1 && <span aria-hidden="true" className="absolute bottom-0 left-3 top-6 w-px bg-border" />}
          <span aria-hidden="true" className={cn("absolute left-0 top-0 flex h-6 w-6 items-center justify-center rounded-full border bg-background text-xs font-medium", bloqueado ? "border-emerald-500 bg-emerald-500/10 text-emerald-600" : "border-primary/40 text-primary")}>{bloqueado ? <LockKeyhole className="h-3 w-3" /> : indice + 1}</span>
          <div className="min-w-0 space-y-3 rounded-xl border bg-card p-3 sm:p-4">
            <div className="flex items-center justify-between gap-2"><p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium"><span aria-hidden="true" className={cn("size-2 rounded-full", coloresHito[indice % coloresHito.length].fondo)} />{t("Hito {numero}", { numero: indice + 1 })}{porcentaje && <span className="text-muted-foreground">{t("{porcentaje} del total", { porcentaje })}</span>}</p><div className="flex shrink-0 gap-1">
              {!sugerencia && <><Button type="button" variant="ghost" size="icon" className="h-9 w-9" disabled={disabled || bloqueado || indice === 0 || bloqueados.includes(value[indice - 1]?.id)} onClick={() => mover(indice, -1)} aria-label={t("Subir hito {numero}", { numero: indice + 1 })}><ArrowUp className="h-4 w-4" /></Button><Button type="button" variant="ghost" size="icon" className="h-9 w-9" disabled={disabled || bloqueado || indice === value.length - 1 || bloqueados.includes(value[indice + 1]?.id)} onClick={() => mover(indice, 1)} aria-label={t("Bajar hito {numero}", { numero: indice + 1 })}><ArrowDown className="h-4 w-4" /></Button></>}
              <Button type="button" variant="ghost" size="icon" className="h-9 w-9 text-muted-foreground hover:text-destructive" disabled={disabled || bloqueado} onClick={() => onChange(value.filter((_, i) => i !== indice))} aria-label={t("Quitar hito {numero}", { numero: indice + 1 })}><Trash2 className="h-4 w-4" /></Button>
            </div></div>
            <div className="space-y-1.5"><Label htmlFor={`${campoId}-titulo`}>{t("Título del hito")}</Label><Input id={`${campoId}-titulo`} value={hito.titulo} maxLength={160} disabled={disabled || bloqueado} required onChange={event => cambiar(indice, { titulo: event.target.value })} placeholder={t("Ej.: Preparación y materiales")} /></div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor={`${campoId}-importe`}>{t("Importe (€)")}</Label>
                <ImporteHito id={`${campoId}-importe`} value={hito.importe_centimos} disabled={disabled || bloqueado || !total}
                  errorLimite={total > 0 && !bloqueado && importe > maximoHito ? t("Con los demás hitos, puedes asignar hasta {importe} a esta fase.", { importe: moneda(maximoHito) }) : undefined}
                  onChange={importe_centimos => cambiar(indice, { importe_centimos })} />
                {total > 0 && !bloqueado && <div className="space-y-1">
                  <input type="range" min="0" max={total} step="1" value={Math.min(importe, total)}
                    disabled={disabled || (maximoHito === 0 && importe === 0)}
                    aria-label={t("Ajustar importe del hito {numero}", { numero: indice + 1 })} aria-valuetext={moneda(importe)}
                    className="block h-7 w-full cursor-pointer accent-emerald-600 disabled:cursor-default"
                    onChange={event => cambiar(indice, { importe_centimos: Math.min(Number(event.target.value), maximoHito) })} />
                  {saldo > 0 && <Button type="button" variant="link" size="sm" className="h-auto min-h-8 whitespace-normal px-0 text-xs text-emerald-700 dark:text-emerald-400" disabled={disabled} onClick={() => cambiar(indice, { importe_centimos: maximoHito })}>{t("Asignar el resto")} · {moneda(saldo)}</Button>}
                </div>}
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor={`${campoId}-fecha`}>{t("Fecha de entrega")}</Label>
                <Input className="min-w-0 max-w-full" id={`${campoId}-fecha`} type="date" value={hito.fecha_limite}
                  min={fechaMin} max={fechaMax} disabled={disabled || bloqueado} required={!sugerencia}
                  aria-invalid={avisoFecha ? true : undefined} aria-describedby={avisoFecha ? `${campoId}-aviso-fecha` : limiteTrabajo ? `${id}-plazo` : undefined}
                  onChange={event => cambiar(indice, { fecha_limite: event.target.value })} />
                {avisoFecha && <p id={`${campoId}-aviso-fecha`} className="text-xs text-destructive" aria-live="polite">{avisoFecha}</p>}
              </div>
            </div>
            <div className="space-y-1.5"><Label htmlFor={`${campoId}-criterio`}>{t("¿Qué debe cumplirse para aprobarlo?")}</Label><Textarea id={`${campoId}-criterio`} rows={2} maxLength={2000} value={hito.criterio_aceptacion} disabled={disabled || bloqueado} required={!sugerencia} onChange={event => cambiar(indice, { criterio_aceptacion: event.target.value })} placeholder={t("Describe el resultado y las evidencias que se entregarán")} /></div>
            {bloqueado && <p className="text-xs text-muted-foreground">{t("Este hito ya tiene un pago asociado. Sus condiciones se conservan en el historial.")}</p>}
          </div>
        </li>
      })}
    </ol>
    <Button type="button" variant="outline" className="min-h-11 w-full border-dashed hover:bg-muted hover:text-foreground" disabled={disabled || value.length >= MAX_HITOS} onClick={() => onChange([...value, nuevoHito()])}><Plus className="mr-2 h-4 w-4" />{t("Añadir hito")}</Button>
    {!sugerencia && <p className="text-xs text-muted-foreground">{t("Los gastos de servicio se calculan para el contrato completo y se reparten entre los hitos.")}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
  </div>
}
