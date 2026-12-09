import { createAdminClient } from "@/lib/supabase/admin"

type Contexto = { params: Promise<{ token: string }> }
const tokenValido = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i

function respuesta(mensaje: string, estado: number, formulario = false) {
  const boton = formulario ? '<form method="post"><button type="submit">Dejar de recibir invitaciones</button></form>' : ""
  return new Response(`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Invitaciones de Diime</title><main><h1>Invitaciones de Diime</h1><p>${mensaje}</p>${boton}</main></html>`, {
    status: estado, headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow", "Content-Security-Policy": "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
    },
  })
}

// Los lectores de correo visitan enlaces de forma automática. Solo POST tramita la baja.
export async function GET(_request: Request, { params }: Contexto) {
  if (!tokenValido.test((await params).token)) return respuesta("El enlace de baja no es válido.", 400)
  return respuesta("Podéis dar de baja este correo para todas las invitaciones externas a solicitudes de Diime.", 200, true)
}

export async function POST(_request: Request, { params }: Contexto) {
  const { token } = await params
  if (!tokenValido.test(token)) return respuesta("El enlace de baja no es válido.", 400)
  const admin = createAdminClient()
  if (!admin) return respuesta("No se pudo registrar la baja. Volved a intentarlo.", 503)
  const { error } = await admin.rpc("baja_invitaciones_matching", { p_token: token })
  if (error) return respuesta("No se pudo registrar la baja. Volved a intentarlo.", 503)
  return respuesta("La baja de las invitaciones externas se ha procesado.", 200)
}
