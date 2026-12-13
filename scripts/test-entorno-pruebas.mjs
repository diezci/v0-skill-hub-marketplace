import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { validarEntornoPruebas } from "./entorno-pruebas.mjs"

const local = {
  VERCEL_GIT_COMMIT_REF: "codex/pruebas",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:57421",
  NEXT_PUBLIC_SITE_URL: "http://127.0.0.1:3217",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "local",
  SUPABASE_SERVICE_ROLE_KEY: "local",
}

test("la rama de pruebas solo arranca en el entorno local aislado", () => {
  assert.doesNotThrow(() => validarEntornoPruebas(local))
  for (const cambio of [
    { VERCEL: "1" },
    { NEXT_PUBLIC_SUPABASE_URL: "https://example.invalid" },
    { NEXT_PUBLIC_SITE_URL: "https://example.invalid" },
    { SUPABASE_SERVICE_ROLE_KEY: "" },
    { NEXT_PUBLIC_SUPABASE_ANON_KEY: "" },
    { DIIME_STRIPE_SECRET_KEY: "externa" },
    { STRIPE_SECRET_KEY: "externa" },
    { RESEND_API_KEY: "externa" },
    { FIREBASE_SERVICE_ACCOUNT_JSON: "externa" },
    { APNS_PRIVATE_KEY: "externa" },
    { BLOB_READ_WRITE_TOKEN: "externa" },
    { CRON_SECRET: "externa" },
  ]) assert.throws(() => validarEntornoPruebas({ ...local, ...cambio }))
})

test("main sigue independiente y la rama local no genera vistas previas", () => {
  assert.doesNotThrow(() => validarEntornoPruebas({ VERCEL_GIT_COMMIT_REF: "main", VERCEL: "1" }))
  const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"))
  assert.deepEqual(config.git.deploymentEnabled, { "codex/pruebas": false })
})
