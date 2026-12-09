import { redirect } from "next/navigation"
import { listarInvitacionesAdmin } from "@/app/actions/admin-invitaciones"
import { getT } from "@/lib/i18n-servidor"
import { PanelInvitaciones } from "./panel"

export const dynamic = "force-dynamic"

export default async function InvitacionesPage() {
  const resultado = await listarInvitacionesAdmin()
  if (!resultado.ok) {
    if (resultado.codigo === "NO_AUTENTICADO") redirect("/auth/login?next=%2Fadmin%2Finvitaciones")
    if (resultado.codigo === "SIN_PERMISO") redirect("/")
    const { t } = await getT()
    return <section className="p-6"><h1 className="text-2xl font-semibold">{t("Invitaciones externas")}</h1>
      <p className="mt-4 text-destructive" role="alert">{t(resultado.error)}</p>
      <a href="/admin/invitaciones" className="mt-4 inline-block text-primary underline">{t("Reintentar")}</a>
    </section>
  }
  const { solicitudes, hayMas, usuarioId } = resultado.data
  return <PanelInvitaciones key={usuarioId} inicial={solicitudes} hayMas={hayMas} usuarioId={usuarioId} />
}
