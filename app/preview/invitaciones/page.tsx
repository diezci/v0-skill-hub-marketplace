import { notFound } from "next/navigation"
import { demoInvitacionesDisponible } from "@/lib/matching/demo-disponible"
import { DemoInvitaciones } from "./demo"

export const dynamic = "force-dynamic"
export const metadata = { title: "Demostración de invitaciones | Diime", robots: { index: false, follow: false } }

export default function PreviewInvitaciones() {
  if (!demoInvitacionesDisponible()) notFound()
  return <DemoInvitaciones />
}
