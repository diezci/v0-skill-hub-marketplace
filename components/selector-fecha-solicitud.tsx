"use client"

import { useState, type ComponentProps } from "react"
import { addDays, format, parseISO } from "date-fns"
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react"
import { DayPicker, type ChevronProps } from "react-day-picker"
import { enGB, es } from "react-day-picker/locale"
import { useIdioma } from "@/components/idioma-provider"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { localeDe } from "@/lib/i18n"
import { esFechaISOValida, fechaHoyEnEspana } from "@/lib/urgencias"

type Props = Omit<ComponentProps<"button">, "value" | "onChange"> & {
  value: string
  onChange: (fecha: string) => void
}

const botonMes = "absolute top-2 grid size-10 cursor-pointer place-items-center rounded-full text-primary outline-none transition-colors hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring aria-disabled:pointer-events-none aria-disabled:opacity-30"

function FlechaMes({ orientation }: ChevronProps) {
  const Icono = orientation === "left" ? ChevronLeft : ChevronRight
  return <Icono className="size-[18px]" aria-hidden="true" />
}

export function SelectorFechaSolicitud({ value, onChange, ...triggerProps }: Props) {
  const { idioma, t } = useIdioma()
  const [abierto, setAbierto] = useState(false)
  const locale = idioma === "es" ? es : enGB
  const idiomaFecha = localeDe(idioma)
  const hoy = parseISO(fechaHoyEnEspana())
  const seleccionada = esFechaISOValida(value) ? parseISO(value) : undefined
  const [mesVisible, setMesVisible] = useState(hoy)
  const etiqueta = triggerProps["aria-label"] ?? t("Fecha exacta")
  const textoFecha = seleccionada && new Intl.DateTimeFormat(idiomaFecha, { dateStyle: "long" }).format(seleccionada)

  function cambiarApertura(abrir: boolean) {
    if (abrir) {
      const inicio = parseISO(fechaHoyEnEspana())
      setMesVisible(seleccionada && seleccionada >= inicio ? seleccionada : inicio)
    }
    setAbierto(abrir)
  }

  function elegir(fecha: Date) {
    onChange(format(fecha, "yyyy-MM-dd"))
    setAbierto(false)
  }

  return (
    <Popover open={abierto} onOpenChange={cambiarApertura}>
      <PopoverTrigger asChild>
        <Button
          {...triggerProps}
          type="button"
          variant="outline"
          aria-label={textoFecha ? `${etiqueta}, ${textoFecha}` : etiqueta}
          className="h-auto min-h-12 w-full min-w-0 justify-start gap-2.5 rounded-xl border-input bg-background px-2.5 py-1.5 text-left whitespace-normal hover:border-primary/40 hover:bg-primary/5 hover:text-foreground dark:hover:bg-primary/10 data-[state=open]:border-primary/50"
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary" aria-hidden="true">
            <CalendarDays className="size-[18px]" />
          </span>
          {textoFecha ? (
            <span>{textoFecha}</span>
          ) : (
            <span className="text-muted-foreground">{t("Selecciona una fecha")}</span>
          )}
          <ChevronDown className="ml-auto size-4 text-muted-foreground" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={8}
        collisionPadding={8}
        aria-label={etiqueta}
        className="flex w-[min(21.5rem,var(--radix-popover-content-available-width))] max-h-(--radix-popover-content-available-height) flex-col overflow-hidden rounded-2xl p-0 shadow-xl"
      >
        <DayPicker
          mode="single"
          required
          autoFocus
          fixedWeeks
          showOutsideDays
          navLayout="around"
          locale={locale}
          lang={idioma}
          className="min-h-0 overflow-y-auto overscroll-contain"
          today={hoy}
          startMonth={hoy}
          month={mesVisible}
          onMonthChange={setMesVisible}
          selected={seleccionada}
          disabled={{ before: hoy }}
          onSelect={elegir}
          components={{ Chevron: FlechaMes }}
          formatters={{
            formatCaption: (mes) => new Intl.DateTimeFormat(idiomaFecha, { month: "long", year: "numeric" }).format(mes),
          }}
          labels={{
            labelPrevious: () => t("Mes anterior"),
            labelNext: () => t("Mes siguiente"),
            labelDayButton: (fecha, { today, selected }) => {
              const completa = format(fecha, "PPPP", { locale })
              return [today && t("Hoy"), completa, selected && t("Seleccionada")].filter(Boolean).join(", ")
            },
          }}
          classNames={{
            month: "relative",
            month_caption: "flex min-h-14 items-center justify-center bg-primary/8 px-12 py-2 text-center text-sm font-semibold text-primary",
            caption_label: "first-letter:uppercase",
            button_previous: `${botonMes} left-2`,
            button_next: `${botonMes} right-2`,
            month_grid: "w-full table-fixed border-separate border-spacing-x-0.5 border-spacing-y-0 px-2 py-2",
            weekday: "h-8 text-center text-xs font-medium uppercase text-muted-foreground",
            day: "p-0 text-center",
            day_button: "inline-grid h-10 w-full max-w-11 cursor-pointer place-items-center rounded-xl text-sm tabular-nums outline-none transition-colors hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:text-muted-foreground/65 disabled:hover:bg-transparent [@media(max-height:700px)]:h-8",
            outside: "[&:not([data-selected]):not([data-today])>button:enabled]:text-muted-foreground",
            today: "[&:not([data-selected])>button]:bg-primary/10 [&:not([data-selected])>button]:font-semibold [&:not([data-selected])>button]:text-primary",
            selected: "[&>button]:bg-primary [&>button]:font-semibold [&>button]:text-primary-foreground [&>button]:hover:bg-primary/90 [&>button]:focus-visible:ring-primary-foreground",
          }}
        />
        <div className="grid shrink-0 grid-cols-2 gap-2 border-t border-border/70 bg-muted/40 p-3 [@media(max-height:700px)]:p-2">
          <Button type="button" variant="outline" className="h-10 rounded-full text-primary hover:border-primary/30 hover:bg-primary/10 hover:text-primary" onClick={() => elegir(hoy)}>
            {t("Hoy")}
          </Button>
          <Button type="button" variant="outline" className="h-10 rounded-full text-primary hover:border-primary/30 hover:bg-primary/10 hover:text-primary" onClick={() => elegir(addDays(hoy, 1))}>
            {t("Mañana")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
