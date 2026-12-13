import { execFileSync } from "node:child_process"

export function validarEntornoPruebas(env = process.env) {
  let rama = env.VERCEL_GIT_COMMIT_REF
  if (!rama && !env.VERCEL) {
    try {
      rama = execFileSync("git", ["branch", "--show-current"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
    } catch {
      // La compilación también puede ejecutarse desde una copia sin Git.
    }
  }
  if (rama !== "codex/pruebas" && env.DIIME_PRUEBAS_LOCAL !== "1") return
  if (env.VERCEL || env.NEXT_PUBLIC_SUPABASE_URL !== "http://127.0.0.1:57421" ||
      env.NEXT_PUBLIC_SITE_URL !== "http://127.0.0.1:3217" ||
      !env.NEXT_PUBLIC_SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("La rama codex/pruebas necesita el Supabase local de pruebas y su archivo .env.local.")
  }
  const servicios = [
    "DIIME_STRIPE_SECRET_KEY", "STRIPE_SECRET_KEY", "DIIME_STRIPE_WEBHOOK_SECRET", "STRIPE_WEBHOOK_SECRET",
    "NEXT_PUBLIC_DIIME_STRIPE_PUBLISHABLE_KEY", "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
    "RESEND_API_KEY", "FIREBASE_SERVICE_ACCOUNT_JSON", "APNS_PRIVATE_KEY", "BLOB_READ_WRITE_TOKEN", "CRON_SECRET",
  ]
  if (servicios.some((clave) => env[clave])) {
    throw new Error("Desconecta pagos, correo, notificaciones, Blob y tareas programadas en la copia de pruebas.")
  }
}
