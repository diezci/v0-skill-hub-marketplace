"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { empresaLocalStore } from "@/lib/empresas/local-store"
import { esEmpresasLocal, obtenerActorEmpresaLocal } from "@/lib/empresas/service"

export type AcreditacionPortfolio = {
  tipo: "personal" | "empresa"
  item_id: string
  revision_id: string
  estado: "pendiente" | "acreditado" | "requiere_informacion"
  titulo: string
  descripcion: string | null
  imagenes: string[] | null
  evidencia_acreditacion: string | null
  contexto_proveedor: string | null
  proveedor: string
  proveedor_id: string
  presentado_en: string
  nota: string | null
}

export async function listarAcreditacionesPortfolio(): Promise<{ data?: AcreditacionPortfolio[]; error?: string }> {
  if (esEmpresasLocal()) {
    try { return await empresaLocalStore.acreditacionesPortfolio(await obtenerActorEmpresaLocal()) }
    catch (error) { return { error: error instanceof Error ? error.message : "No se pudieron cargar los proyectos." } }
  }
  const supabase = await createClient()
  if (!supabase) return { error: "Base de datos no disponible" }
  const [personal, empresa] = await Promise.all([
    supabase.rpc("portfolio_acreditaciones_listar"),
    supabase.rpc("empresa_portfolio_acreditaciones_listar"),
  ])
  const error = personal.error ?? empresa.error
  if (error) return { error: error.message }

  type Revision = Omit<AcreditacionPortfolio, "tipo">
  const data = [
    ...(personal.data || []).map((item: Revision) => ({ ...item, tipo: "personal" as const })),
    ...(empresa.data || []).map((item: Revision) => ({ ...item, tipo: "empresa" as const })),
  ]
  data.sort((a, b) => Date.parse(a.presentado_en) - Date.parse(b.presentado_en) || a.item_id.localeCompare(b.item_id))
  return { data }
}

export async function revisarAcreditacionPortfolio(input: {
  tipo: "personal" | "empresa"; itemId: string; revisionId: string
  decision: "acreditado" | "requiere_informacion"; nota: string
}) {
  if (esEmpresasLocal()) {
    try {
      const result = await empresaLocalStore.revisarAcreditacionPortfolio(await obtenerActorEmpresaLocal(), input)
      if (result.error) return { error: result.error }
      for (const route of ["/admin/portfolio", "/local-mi-empresa-preview", "/mi-empresa", "/mi-empresa/vista-previa"]) revalidatePath(route)
      revalidatePath("/empresa/[id]", "page")
      return { success: true }
    } catch (error) { return { error: error instanceof Error ? error.message : "No se pudo guardar la revisión." } }
  }
  const supabase = await createClient()
  if (!supabase) return { error: "Base de datos no disponible" }
  const procedimiento = input.tipo === "empresa" ? "empresa_portfolio_acreditacion_revisar" : "portfolio_acreditacion_revisar"
  const { error } = await supabase.rpc(procedimiento, {
    p_item_id: input.itemId, p_revision_id: input.revisionId,
    p_decision: input.decision, p_nota: input.nota,
  })
  if (error) return { error: error.message }
  for (const route of ["/admin/portfolio", "/mi-perfil", "/mi-empresa", "/mi-empresa/vista-previa"]) revalidatePath(route)
  revalidatePath("/profesional/[id]", "page")
  revalidatePath("/empresa/[id]", "page")
  return { success: true }
}
