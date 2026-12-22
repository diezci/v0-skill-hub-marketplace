// The QA boundary is a whole build and an independent database. Never switch
// tenants from a URL, a cookie, a user's role or a client-supplied header.
export const cuentaStripeQA = "acct_1USOyz3B6hPi56bO"
export const sitioQA = "https://pruebas.diime.es"
export const sitioLocal = "http://127.0.0.1:3747"
const baseLocal = "http://127.0.0.1:56321"

function exigir(ok, motivo) {
  if (!ok) throw new Error("QA privada bloqueada. " + motivo)
}

export function validarEntornoQA(env, build) {
  const modo = env.DIIME_PRIVATE_QA || "off"
  exigir(modo === build, "El modo del servidor difiere de la compilación.")
  if (modo === "off") {
    exigir(!env.DIIME_QA_ACCESS && !env.DIIME_QA_SUPABASE_REF, "Falta el modo de la instancia privada.")
    exigir(env.NEXT_PUBLIC_SITE_URL !== sitioQA, "Falta el modo privado.")
    return
  }
  exigir(["simulator", "stripe-test"].includes(modo), "Modo desconocido.")
  const local = env.NEXT_PUBLIC_SITE_URL === sitioLocal
  if (local) {
    exigir(!env.VERCEL && env.NEXT_PUBLIC_SUPABASE_URL === baseLocal, "Se requiere la base local.")
  } else {
    exigir(
      env.VERCEL_PROJECT_ID !== "prj_fEPKsUjYeaBo6FzRM6M13dIGgwB4",
      "Usa un proyecto de Vercel independiente.",
    )
    const ref = env.DIIME_QA_SUPABASE_REF || ""
    exigir(modo === "stripe-test" && env.NEXT_PUBLIC_SITE_URL === sitioQA, "Origen privado incorrecto.")
    exigir(
      /^[a-z]{20}$/.test(ref) &&
        ref !== "ndzpkwdkbnxaedsouwzx" &&
        env.NEXT_PUBLIC_SUPABASE_URL === "https://" + ref + ".supabase.co",
      "Se requiere otro proyecto Supabase exclusivo de pruebas.",
    )
    exigir(/^[a-f0-9]{64}$/.test(env.DIIME_QA_ACCESS || ""), "Falta la contraseña del entorno privado.")
  }

  exigir(env.SUPABASE_SERVICE_ROLE_KEY && env.NEXT_PUBLIC_SUPABASE_ANON_KEY, "Faltan credenciales de pruebas.")
  for (const nombre of [
    "RESEND_API_KEY",
    "APNS_PRIVATE_KEY",
    "FIREBASE_SERVICE_ACCOUNT_JSON",
    "BLOB_READ_WRITE_TOKEN",
    "CRON_SECRET",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
    "STRIPE_PAYMENT_METHOD_CONFIGURATION_ID",
    "NEXT_PUBLIC_DEV_SUPABASE_REDIRECT_URL",
  ])
    exigir(!env[nombre], "Variable incompatible con pruebas privadas (" + nombre + ").")

  const key = env.DIIME_STRIPE_SECRET_KEY || ""
  exigir(/^whsec_[A-Za-z0-9_]+$/.test(env.DIIME_STRIPE_WEBHOOK_SECRET || ""), "Falta la firma de pruebas.")
  if (modo === "simulator") {
    exigir(
      /^sk_test_local_[a-f0-9]{64}$/.test(key) && !env.NEXT_PUBLIC_DIIME_STRIPE_PUBLISHABLE_KEY,
      "El emulador solo acepta su clave efímera.",
    )
  } else {
    exigir(
      /^[rs]k_test_[a-zA-Z0-9]+$/.test(key) &&
        /^pk_test_[a-zA-Z0-9]+$/.test(env.NEXT_PUBLIC_DIIME_STRIPE_PUBLISHABLE_KEY || ""),
      "Se requieren claves de Stripe TEST.",
    )
  }
}

// Only the read-only identity and mode checks can run before this guard.
export async function verificarStripeQA(stripe) {
  const [cuenta, saldo] = await Promise.all([stripe.accounts.retrieve(), stripe.balance.retrieve()])
  exigir(cuenta.id === cuentaStripeQA && saldo.livemode === false, "Stripe no es Diime Workflow QA.")
}

// A hosted QA project must use automatic confirmation and email/password
// only. Check both the Auth configuration and the profile census at startup.
export async function verificarAuthQA(env, request) {
  validarEntornoQA(env, "stripe-test")
  const base = env.NEXT_PUBLIC_SUPABASE_URL
  const get = async (path, key) => {
    const headers = { apikey: key }
    if (key.startsWith("eyJ")) headers.Authorization = "Bearer " + key
    const response = await request(base + path, {
      method: "GET",
      headers,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    })
    exigir(response.ok, "No se pudo comprobar el aislamiento de Supabase.")
    return response.json()
  }
  const auth = await get("/auth/v1/settings", env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  exigir(
    auth.mailer_autoconfirm === true &&
      auth.external?.email === true &&
      !auth.disable_signup &&
      !Object.entries(auth.external).some(([k, v]) => k !== "email" && v),
    "Auth debe confirmar automáticamente únicamente el correo de prueba, sin acceso social.",
  )
  const perfiles = await get(
    "/rest/v1/profiles?select=id&or=(email.is.null,email.not.ilike.*%40example.test)&limit=1",
    env.SUPABASE_SERVICE_ROLE_KEY,
  )
  exigir(Array.isArray(perfiles) && !perfiles.length, "Hay perfiles ajenos al entorno de pruebas.")
}
