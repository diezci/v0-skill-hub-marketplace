"use client"

import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { FilePlus2, LockKeyhole } from "lucide-react"
import { useT } from "@/components/idioma-provider"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"

export function InicioMisSolicitudes({ sinSesion = false }: { sinSesion?: boolean }) {
  const t = useT()
  const query = useSearchParams().toString()
  const siguiente = encodeURIComponent(query ? `/mis-solicitudes?${query}` : "/mis-solicitudes")
  const Icono = sinSesion ? LockKeyhole : FilePlus2

  return (
    <Card className="mx-auto max-w-2xl py-8 sm:py-12">
      <CardContent className="flex flex-col items-center text-center">
        <div className="mb-5 rounded-full bg-primary/10 p-4 text-primary">
          <Icono className="size-7" aria-hidden="true" />
        </div>
        <h2 className="text-balance text-xl font-semibold tracking-tight sm:text-2xl">
          {sinSesion
            ? t("Regístrate o inicia sesión para ver tus solicitudes")
            : t("Todavía no tienes solicitudes en esta cuenta")}
        </h2>
        <p className="mt-3 max-w-md text-pretty leading-relaxed text-muted-foreground">
          {sinSesion
            ? t("Al entrar, verás las solicitudes que hayas publicado con esa cuenta. Si aún no tienes ninguna, podrás crear la primera.")
            : t("Cuéntanos qué servicio necesitas. Aquí podrás ver tu solicitud y comparar las ofertas de los profesionales.")}
        </p>
        <div className="mt-6 flex w-full flex-col justify-center gap-3 sm:flex-row">
          {sinSesion ? (
            <>
              <Button asChild size="lg">
                <Link href={`/auth/registro?next=${siguiente}`}>{t("Regístrate gratis")}</Link>
              </Button>
              <Button asChild size="lg" variant="outline">
                <Link href={`/auth/login?next=${siguiente}`}>{t("nav.entrar")}</Link>
              </Button>
            </>
          ) : (
            <Button asChild size="lg">
              <Link href="/#publicar-demanda">{t("Publicar una solicitud")}</Link>
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  )
}

export function ErrorCargaSolicitudes({ reintentar }: { reintentar?: () => void }) {
  const t = useT()
  const router = useRouter()
  return (
    <div role="alert" className="space-y-3 rounded-lg border border-destructive/40 p-6">
      <p>{t("No se pudieron cargar tus solicitudes y trabajos. Inténtalo de nuevo.")}</p>
      <Button onClick={reintentar ?? (() => router.refresh())}>{t("Reintentar")}</Button>
    </div>
  )
}
