"use client"

import type { ReactNode } from "react"
import { usePathname } from "next/navigation"
import { AppChrome } from "@/components/app-chrome"
import { CapacitorBridge } from "@/components/capacitor-bridge"
import { IdiomaLocal, IdiomaProvider } from "@/components/idioma-provider"
import { RegistrarSW } from "@/components/registrar-sw"
import { Toaster } from "@/components/ui/toaster"
import type { ActorEmpresa } from "@/lib/empresas/types"
import type { Idioma } from "@/lib/i18n"

export function MarcoAplicacion({ children, idioma, actorEmpresaLocal }: {
  children: ReactNode; idioma: Idioma; actorEmpresaLocal?: ActorEmpresa | null
}) {
  const ruta = usePathname()
  if (ruta === "/preview/invitaciones") {
    return <IdiomaLocal idioma={idioma}><main className="min-h-screen">{children}</main><Toaster /></IdiomaLocal>
  }
  return (
    <IdiomaProvider idioma={idioma}>
      <div className="flex flex-col min-h-screen">
        <AppChrome actorEmpresaLocal={actorEmpresaLocal}>{children}</AppChrome>
      </div>
      <Toaster />
      <RegistrarSW />
      <CapacitorBridge />
    </IdiomaProvider>
  )
}
