import { validarEntornoQA, verificarStripeQA, verificarAuthQA, sitioQA } from "./lib/qa-privada.mjs"

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return
  // Compare baked-in public settings with the runtime before serving requests.
  const build = process.env.DIIME_QA_BUILD || "off"
  validarEntornoQA(process.env, build)
  if (build === "off") return
  const publicConfig = {
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_DIIME_STRIPE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_DIIME_STRIPE_PUBLISHABLE_KEY,
  }
  for (const [key, value] of Object.entries(publicConfig)) {
    if (value !== process.env[key]) throw new Error("La configuración privada no coincide con la compilación.")
  }
  if (build === "stripe-test") {
    const { stripe } = await import("./lib/stripe")
    await verificarStripeQA(stripe)
    if (publicConfig.NEXT_PUBLIC_SITE_URL === sitioQA) await verificarAuthQA(process.env, fetch)
  }
}
