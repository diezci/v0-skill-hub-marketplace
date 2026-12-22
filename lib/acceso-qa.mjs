import { timingSafeEqual } from "node:crypto"
import { sitioLocal, sitioQA } from "./qa-privada.mjs"

// Result is "app", "webhook", "login" or "deny". The public app never
// acquires a test session, even when called with a QA header or cookie.
export function accesoQA(env, host, auth, method, path) {
  const privado = env.DIIME_PRIVATE_QA && env.DIIME_PRIVATE_QA !== "off"
  if (!privado) return host === new URL(sitioQA).host ? "deny" : "app"
  if (env.NEXT_PUBLIC_SITE_URL === sitioLocal) {
    return host === new URL(sitioLocal).host ? "app" : "deny"
  }
  if (
    env.DIIME_PRIVATE_QA !== "stripe-test" ||
    env.NEXT_PUBLIC_SITE_URL !== sitioQA ||
    host !== new URL(sitioQA).host ||
    !/^[a-f0-9]{64}$/.test(env.DIIME_QA_ACCESS || "")
  )
    return "deny"

  // The route verifies Stripe's signature and livemode before any mutation.
  if (path === "/api/stripe/webhook" && method === "POST") return "webhook"
  const expected = Buffer.from("Basic " + Buffer.from("diime:" + env.DIIME_QA_ACCESS).toString("base64"))
  const actual = Buffer.from(auth || "")
  return actual.length === expected.length && timingSafeEqual(actual, expected) ? "app" : "login"
}
