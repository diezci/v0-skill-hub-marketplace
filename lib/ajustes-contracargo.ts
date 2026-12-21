import "server-only"
import type { SupabaseClient } from "@supabase/supabase-js"

// La conciliación solo admite la pérdida del cargo íntegro. Si la transferencia
// ya se hizo, su reversión se registra aparte y el pago original no cambia.
export async function ajustesContracargo(db: SupabaseClient, ids: string[]) {
  const ajustes = new Map<string, { revertido: boolean }>()
  const unicos = [...new Set(ids)]
  for (let inicio = 0; inicio < unicos.length; inicio += 60) {
    const { data, error } = await db.from("disputas")
      .select("escrow_id, stripe_transfer_reversal_id")
      .in("escrow_id", unicos.slice(inicio, inicio + 60))
      .eq("origen", "stripe")
      .eq("estado", "resuelta")
      .eq("stripe_disputa_estado", "lost")
      .eq("contracargo_conciliacion->>estado", "completada")
      .eq("contracargo_conciliacion->>resultado", "lost")
    if (error) throw error
    for (const fila of data) {
      ajustes.set(fila.escrow_id, { revertido: Boolean(fila.stripe_transfer_reversal_id) })
    }
  }
  return ajustes
}
