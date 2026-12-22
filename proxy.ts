import { updateSession } from "@/lib/supabase/middleware"
import { accesoQA } from "@/lib/acceso-qa.mjs"
import { NextResponse, type NextRequest } from "next/server"

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname
  const headers = request.headers
  const acceso = accesoQA(process.env, headers.get("host"), headers.get("authorization"), request.method, path)
  if (acceso === "deny") return new NextResponse(null, { status: 404 })
  if (acceso === "login") {
    return new NextResponse(null, {
      status: 401,
      headers: { "WWW-Authenticate": 'Basic realm="Diime QA"', "Cache-Control": "private, no-store" },
    })
  }
  if (acceso === "webhook") return NextResponse.next()
  const response = await updateSession(request)
  if (process.env.DIIME_PRIVATE_QA && process.env.DIIME_PRIVATE_QA !== "off") {
    response.headers.set("Cache-Control", "private, no-store")
    response.headers.set("X-Robots-Tag", "noindex, nofollow")
    response.headers.set("Referrer-Policy", "no-referrer")
  }
  return response
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
}
