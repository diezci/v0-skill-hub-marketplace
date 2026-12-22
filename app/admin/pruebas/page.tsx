import { notFound } from "next/navigation"
import { FlaskConical, ExternalLink, ShieldCheck } from "lucide-react"
import { createClient } from "@/lib/supabase/server"
import { sitioQA } from "@/lib/qa-privada.mjs"
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { idiomaActual } from "@/lib/i18n-servidor"

const workflow = "https://github.com/diezci/v0-skill-hub-marketplace/actions/workflows/diime-qa-privada.yml"

export default async function PruebasPrivadas() {
  const db = await createClient()
  if (!db) notFound()
  const { data: { user } } = await db.auth.getUser()
  if (!user) notFound()
  const { data: perfil } = await db.from("profiles").select("es_admin").eq("id", user.id).single()
  if (!perfil?.es_admin) notFound()

  const en = await idiomaActual() === "en"
  const sha = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7)
  const habilitado = process.env.DIIME_QA_PORTAL === sitioQA && process.env.NEXT_PUBLIC_SITE_URL !== sitioQA
  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold">{en ? "Private tests" : "Pruebas privadas"}</h1>
        {sha && <p className="text-sm text-muted-foreground">{en ? "Version" : "Versión"} <code>{sha}</code></p>}
      </header>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><FlaskConical className="size-5" />
            {en ? "Automated simulation" : "Simulación automática"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p>{en
            ? "GitHub Actions runs this version in a temporary environment with its own accounts, notifications and simulated payments. It checks the public site without submitting valid signups."
            : "GitHub Actions ejecuta esta versión en un entorno temporal con cuentas, avisos y pagos simulados. Comprueba la web pública sin enviar altas válidas."}</p>
          <p className="text-muted-foreground">{en
            ? "Use Run workflow on main. Choose piloto for a quick check or completo for 2,000 users. Starting a run requires write access to the repository."
            : "En GitHub, pulsa Run workflow en la rama main. Elige piloto para una prueba breve o completo para 2.000 usuarios. Para iniciarla necesitas permiso de escritura en el repositorio."}</p>
          <Button asChild><a href={workflow} target="_blank" rel="noopener noreferrer">
            {en ? "Run or review tests" : "Ejecutar o revisar pruebas"} <ExternalLink className="size-4" />
          </a></Button>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><ShieldCheck className="size-5" />
          Stripe TEST
        </CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          {habilitado ? <>
            <p>{en ? "Use only synthetic data and test cards in the private site." : "Utiliza solo datos ficticios y tarjetas de prueba en el sitio privado."}</p>
            <Button asChild variant="outline"><a href={sitioQA} target="_blank" rel="noopener noreferrer">
              {en ? "Open private site" : "Abrir sitio privado"} <ExternalLink className="size-4" />
            </a></Button></> :
            <p className="text-muted-foreground">{en
              ? "The interactive site requires a separate database and the Diime Workflow QA sandbox. It is not enabled here."
              : "El sitio interactivo requiere una base independiente y la cuenta de pruebas Diime Workflow QA. El acceso desde aquí está desactivado."}</p>}
        </CardContent>
      </Card>
    </div>
  )
}
