import { isAuthSessionMissingError } from "@supabase/supabase-js"
import { getT } from "@/lib/i18n-servidor"
import { createClient } from "@/lib/supabase/server"
import { ErrorCargaSolicitudes, InicioMisSolicitudes } from "@/components/avisos-mis-solicitudes"
import MisSolicitudes from "@/components/mis-solicitudes"

export async function generateMetadata() {
  const { t } = await getT()
  return {
    title: t("Mis Solicitudes | Diime"),
    description: t("Gestiona tus solicitudes de servicios publicadas y revisa las ofertas recibidas"),
  }
}

export default async function MisSolicitudesPage() {
  const { t } = await getT()
  const supabase = await createClient()
  const sesion = await supabase?.auth.getUser().catch(() => null)
  const usuario = sesion?.data.user
  const error = sesion?.error
  const falloSesion = !sesion || (error && !isAuthSessionMissingError(error) && error.status !== 401 && error.status !== 403)

  return (
    <div className="container mx-auto px-4 pb-28 pt-6 sm:py-8">
      <h1 className="mb-6 text-3xl font-bold">{t("Mis Solicitudes")}</h1>
      {falloSesion ? (
        <ErrorCargaSolicitudes />
      ) : error || !usuario || usuario.is_anonymous ? (
        <InicioMisSolicitudes sinSesion />
      ) : (
        <MisSolicitudes key={usuario.id} />
      )}
    </div>
  )
}
