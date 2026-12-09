import { updateSession } from "@/lib/supabase/middleware"
import { demoInvitacionesDisponible } from "@/lib/matching/demo-disponible"
import { NextResponse, type NextRequest } from "next/server"

// Next 16 sustituye la convención "middleware" por "proxy": el fichero debe
// llamarse proxy.ts y exportar `proxy`. El comportamiento es el mismo, seguimos
// refrescando la sesión de Supabase en cada petición.
export async function proxy(request: NextRequest) {
  if (request.nextUrl.pathname === "/preview/invitaciones") {
    if (!demoInvitacionesDisponible()) return new NextResponse(null, { status: 404 })
    if (!["GET", "HEAD"].includes(request.method)) return new NextResponse(null, { status: 405, headers: { Allow: "GET, HEAD" } })
    return NextResponse.next()
  }
  return await updateSession(request)
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
}
