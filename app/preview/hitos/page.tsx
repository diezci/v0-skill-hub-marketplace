import { notFound } from "next/navigation"
import { PreviewHitos } from "@/components/hitos/preview-hitos"

export default async function HitosPreviewPage({ searchParams }: { searchParams: Promise<{ pantalla?: string }> }) {
  if (process.env.NODE_ENV !== "development") notFound()
  const { pantalla } = await searchParams
  return <PreviewHitos inicial={pantalla === "solicitud" || pantalla === "oferta" ? pantalla : "trabajo"} />
}
