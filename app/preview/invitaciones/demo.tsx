"use client"

import { useState } from "react"
import dynamic from "next/dynamic"
import { useT } from "@/components/idioma-provider"
import { crearSimuladorInvitaciones, type MensajeSimulado } from "./simulador"

function CargandoPanel() {
  const t = useT()
  return <p role="status" className="p-4 text-sm text-muted-foreground">{t("Cargando panel de invitaciones…")}</p>
}

// All demo actions run in this tab. Show the controls once they can accept input.
const InvitacionesExternas = dynamic(() => import("@/components/admin/invitaciones-externas").then(m => m.InvitacionesExternas), {
  ssr: false, loading: CargandoPanel,
})

export function DemoInvitaciones() {
  const t = useT()
  const [mensajes, setMensajes] = useState<MensajeSimulado[]>([])
  const [demo] = useState(() => crearSimuladorInvitaciones(m => setMensajes(previos => [m, ...previos])))
  return <div className="container mx-auto min-w-0 max-w-5xl space-y-6 p-4 sm:p-8">
    <aside className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
      <strong>{t("Demostración con datos ficticios")}</strong>
      <p>{t("Al enviar, el correo aparece en la bandeja de prueba de esta página. Puedes usar una dirección inventada. Al recargar se reinicia la demostración.")}</p>
    </aside>
    <InvitacionesExternas inicial={demo.inicial} hayMas={false} usuarioId={demo.usuarioId} acciones={demo.acciones} />
    <section aria-labelledby="bandeja-demo" className="min-w-0 space-y-3 rounded-lg border p-4">
      <h2 id="bandeja-demo" className="font-semibold">{t("Bandeja de prueba")}</h2>
      {!mensajes.length && <p className="text-sm text-muted-foreground">{t("Aquí aparecerán los correos que envíes en la demostración.")}</p>}
      {mensajes.map(m => <article key={m.destinoId} className="space-y-2 border-t pt-3 text-sm [overflow-wrap:anywhere]">
        <p>{t("Para {email}", { email: m.email })}</p><h3 className="font-semibold">{m.asunto}</h3>
        <p className="whitespace-pre-wrap">{m.cuerpo}</p><p className="text-muted-foreground">{m.pie}</p>
      </article>)}
    </section>
  </div>
}
