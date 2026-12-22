"use client"

import { useT } from "@/components/idioma-provider"

import type React from "react"

import { createClient } from "@/lib/supabase/client"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import Link from "next/link"
import { useState } from "react"
import { Mail, AlertCircle, CheckCircle2, ArrowLeft } from "lucide-react"

export default function RecuperarContrasenaPage() {
  const t = useT()
  const [email, setEmail] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const [isLoading, setIsLoading] = useState(false)

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault()
    if (process.env.DIIME_QA_BUILD === "stripe-test" || process.env.DIIME_QA_BUILD === "simulator") {
      setError("El envío de correos está desactivado en pruebas privadas.")
      return
    }
    const supabase = createClient()
    setIsLoading(true)
    setError(null)
    setSuccess(false)

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/auth/actualizar-contrasena`,
      })

      if (error) throw error

      setSuccess(true)
    } catch (error: unknown) {
      setError(error instanceof Error ? t(error.message) : "Error al enviar el email")
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <div
      className="relative flex min-h-screen w-full items-center justify-center overflow-hidden bg-neutral-950 bg-cover bg-center bg-fixed p-6"
      style={{ backgroundImage: "url('/background-working-gray.jpg')" }}
    >
      <div
        className="absolute inset-0 bg-gradient-to-br from-neutral-950/80 via-neutral-950/50 to-emerald-950/80"
        aria-hidden="true"
      />
      <div
        className="absolute -left-24 top-1/4 h-72 w-72 rounded-full bg-emerald-400/20 blur-3xl"
        aria-hidden="true"
      />
      <div
        className="absolute -right-20 bottom-0 h-80 w-80 rounded-full bg-emerald-600/15 blur-3xl"
        aria-hidden="true"
      />

      <div className="relative z-10 w-full max-w-md">
        <Card className="border-white/10 bg-card/95 shadow-2xl backdrop-blur-xl">
          <CardHeader className="space-y-1 text-center pb-6">
            <CardTitle className="text-3xl font-bold tracking-tight">{t("Recuperar Contraseña")}</CardTitle>
            <CardDescription className="text-base">
              {t("Ingresa tu email y te enviaremos un enlace para restablecer tu contraseña")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!success ? (
              <form onSubmit={handleResetPassword} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="email" className="text-sm font-medium">
                    {t("Email")}
                  </Label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      id="email"
                      type="email"
                      placeholder={t("tu@email.com")}
                      className="pl-10"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </div>
                </div>

                {error && (
                  <div className="text-sm text-red-500 bg-red-50 p-3 rounded-lg flex items-start gap-2">
                    <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
                    <span>{t(error)}</span>
                  </div>
                )}

                <Button type="submit" className="w-full h-11" disabled={isLoading}>
                  {isLoading ? t("Enviando...") : t("Enviar enlace de recuperación")}
                </Button>

                <div className="text-center">
                  <Link
                    href="/auth/login"
                    className="text-sm text-muted-foreground hover:text-primary inline-flex items-center gap-1"
                  >
                    <ArrowLeft className="h-3 w-3" />
                    {t("Volver al inicio de sesión")}
                  </Link>
                </div>
              </form>
            ) : (
              <div className="space-y-4 text-center">
                <div className="mx-auto w-12 h-12 rounded-full bg-green-100 flex items-center justify-center">
                  <CheckCircle2 className="h-6 w-6 text-green-600" />
                </div>
                <div className="space-y-2">
                  <h3 className="font-semibold text-lg">{t("¡Email enviado!")}</h3>
                  <p className="text-sm text-muted-foreground">
                    {t("Hemos enviado un enlace de recuperación a")} <strong>{email}</strong>{t(". Por favor revisa tu bandeja de entrada y sigue las instrucciones.")}
                  </p>
                </div>
                <Button asChild variant="outline" className="w-full bg-transparent">
                  <Link href="/auth/login">{t("Volver al inicio de sesión")}</Link>
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
