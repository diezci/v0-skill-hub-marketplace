import { test } from "node:test"
import assert from "node:assert/strict"
import { accesoQA } from "../lib/acceso-qa.mjs"
import { validarEntornoQA, verificarStripeQA, cuentaStripeQA, sitioQA, sitioLocal } from "../lib/qa-privada.mjs"
import { readFileSync } from "node:fs"
import ts from "typescript"
import vm from "node:vm"
import Stripe from "stripe"

const local = {
  DIIME_PRIVATE_QA: "simulator",
  NEXT_PUBLIC_SITE_URL: sitioLocal,
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:56321",
  SUPABASE_SERVICE_ROLE_KEY: "local-admin",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "local-anon",
  DIIME_STRIPE_SECRET_KEY: "sk_test_local_" + "a".repeat(64),
  DIIME_STRIPE_WEBHOOK_SECRET: "whsec_fixture",
}
const ref = "q".repeat(20)
const qa = {
  ...local,
  DIIME_PRIVATE_QA: "stripe-test",
  NEXT_PUBLIC_SITE_URL: sitioQA,
  DIIME_QA_SUPABASE_REF: ref,
  NEXT_PUBLIC_SUPABASE_URL: "https://" + ref + ".supabase.co",
  DIIME_QA_ACCESS: "b".repeat(64),
  DIIME_STRIPE_SECRET_KEY: "rk_test_fixture",
  NEXT_PUBLIC_DIIME_STRIPE_PUBLISHABLE_KEY: "pk_test_fixture",
}
const host = new URL(sitioQA).host
const basic = "Basic " + Buffer.from("diime:" + qa.DIIME_QA_ACCESS).toString("base64")

test("La configuración normal no activa QA por una cabecera o por el dominio reservado", () => {
  validarEntornoQA({}, "off")
  assert.equal(accesoQA({}, "www.diime.es", basic, "GET", "/?qa=1"), "app")
  assert.equal(accesoQA({}, host, basic, "GET", "/"), "deny")
  assert.throws(() => validarEntornoQA({ NEXT_PUBLIC_SITE_URL: sitioQA }, "off"))
  assert.throws(() => validarEntornoQA(qa, "off"))
  assert.throws(() => validarEntornoQA({}, "stripe-test"))
  assert.throws(() => validarEntornoQA({ ...qa, DIIME_PRIVATE_QA: "typo" }, "typo"))
})
test("El emulador solo puede usar la base y los servicios locales", () => {
  validarEntornoQA(local, "simulator")
  for (const cambio of [
    { VERCEL: "1" },
    { NEXT_PUBLIC_SITE_URL: sitioQA },
    { DIIME_STRIPE_SECRET_KEY: "rk_test_fixture" },
    { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:56321@outside.invalid" },
    { NEXT_PUBLIC_DIIME_STRIPE_PUBLISHABLE_KEY: "pk_test_fixture" },
  ])
    assert.throws(() => validarEntornoQA({ ...local, ...cambio }, "simulator"))
  assert.equal(accesoQA(local, "www.diime.es", basic, "POST", "/"), "deny")
})
test("No se admite un entorno privado mezclado con producción", () => {
  validarEntornoQA(qa, "stripe-test")
  const prod = "ndzpkwdkbnxaedsouwzx"
  for (const cambio of [
    { DIIME_QA_SUPABASE_REF: prod, NEXT_PUBLIC_SUPABASE_URL: "https://" + prod + ".supabase.co" },
    { NEXT_PUBLIC_SUPABASE_URL: qa.NEXT_PUBLIC_SUPABASE_URL + ".invalid" },
    { NEXT_PUBLIC_SITE_URL: "https://www.diime.es" },
    { DIIME_STRIPE_SECRET_KEY: "sk_live_fixture" },
    { NEXT_PUBLIC_DIIME_STRIPE_PUBLISHABLE_KEY: "pk_live_fixture" },
    { DIIME_QA_ACCESS: "" },
    { DIIME_STRIPE_WEBHOOK_SECRET: "" },
    { SUPABASE_SERVICE_ROLE_KEY: "" },
    ...[
      "STRIPE_SECRET_KEY",
      "STRIPE_WEBHOOK_SECRET",
      "FIREBASE_SERVICE_ACCOUNT_JSON",
      "RESEND_API_KEY",
      "APNS_PRIVATE_KEY",
      "BLOB_READ_WRITE_TOKEN",
      "CRON_SECRET",
    ].map((k) => ({ [k]: "fixture" })),
  ])
    assert.throws(() => validarEntornoQA({ ...qa, ...cambio }, "stripe-test"))
})
test("El sitio privado exige su propia contraseña y limita la excepción al webhook firmado", () => {
  assert.equal(accesoQA(qa, host, basic, "GET", "/"), "app")
  assert.equal(accesoQA(qa, "www.diime.es", basic, "POST", "/"), "deny")
  for (const bad of [null, "", basic.slice(0, -2) + "zz"]) {
    assert.equal(accesoQA(qa, host, bad, "POST", "/auth/registro"), "login")
    assert.equal(accesoQA(qa, host, bad, "GET", "/api/stripe/webhook"), "login")
    assert.equal(accesoQA(qa, host, bad, "POST", "/api/stripe/webhook/otro"), "login")
    assert.equal(accesoQA(qa, host, bad, "POST", "/api/stripe/webhook"), "webhook")
  }
})
test("La cuenta Stripe debe ser Diime Workflow QA y confirmar livemode=false", async () => {
  const sdk = (id, livemode) => ({
    accounts: { retrieve: async () => ({ id }) },
    balance: { retrieve: async () => ({ livemode }) },
  })
  await verificarStripeQA(sdk(cuentaStripeQA, false))
  for (const caso of [
    [cuentaStripeQA, true],
    [cuentaStripeQA, null],
    ["otra", false],
  ])
    await assert.rejects(verificarStripeQA(sdk(...caso)))
})
function compilar(file, env, deps) {
  const module = { exports: {} }
  const out = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  vm.runInNewContext(out, {
    module,
    exports: module.exports,
    require: (n) => deps[n] || {},
    process: { env },
    console,
    Date,
  })
  return module.exports
}
test("Una notificación firmada live se rechaza antes de consultar Supabase", async () => {
  const sdk = new Stripe(qa.DIIME_STRIPE_SECRET_KEY)
  let consultas = 0
  const ruta = compilar("app/api/stripe/webhook/route.ts", qa, {
    "@/lib/stripe": { stripe: sdk },
    "next/server": { NextResponse: { json: (body, options) => options } },
    "@supabase/supabase-js": {
      createClient: () => {
        consultas++
        throw Error("Acceso a la base")
      },
    },
  })
  for (const livemode of [true, undefined]) {
    const payload = JSON.stringify({ id: "evt_fixture", type: "checkout.session.completed", livemode })
    const firma = sdk.webhooks.generateTestHeaderString({ payload, secret: qa.DIIME_STRIPE_WEBHOOK_SECRET })
    const res = await ruta.POST({ headers: { get: () => firma }, text: async () => payload })
    assert.equal(res.status, 400)
  }
  assert.equal(consultas, 0)
})
test("Los correos y push se detienen antes de cargar destinatarios", async () => {
  let lecturas = 0
  const deps = {
    "@/lib/supabase/admin": {
      createAdminClient: () => {
        lecturas++
        throw Error()
      },
    },
  }
  const mail = compilar("lib/emails/enviar.ts", qa, deps)
  const push = compilar("lib/push/enviar.ts", qa, deps)
  await mail.enviarAvisoPorEmail({ tipo: "demanda_nueva", usuarioId: "qa" })
  assert.equal((await push.enviarPushAUsuario("qa", {})).enviados, 0)
  assert.equal(lecturas, 0)
})
test("Una dirección externa no alcanza Auth en el sitio aislado", async () => {
  let lecturas = 0
  const auth = compilar("app/actions/auth.ts", qa, {
    "@/lib/supabase/server": {
      createClient: () => {
        lecturas++
      },
    },
  })
  const res = await auth.registrarUsuario({
    tipoEntidad: "particular",
    aceptaTerminos: true,
    confirmaMayoriaEdad: true,
    nombre: "QA",
    apellido: "QA",
    email: "empleado@example.com",
  })
  assert.match(res.error, /@example\.test/)
  assert.equal(lecturas, 0)
})

test("El arranque alojado bloquea el correo externo, la autenticación social y las bases con perfiles ajenos", async () => {
  const { verificarAuthQA } = await import("../lib/qa-privada.mjs")
  const config = { external: { email: true, google: false }, mailer_autoconfirm: true, disable_signup: false }
  const transporte = (settings, profiles) => async (url, opts) => {
    assert.equal(opts.redirect, "error")
    assert.equal(new URL(url).origin, qa.NEXT_PUBLIC_SUPABASE_URL)
    assert.equal(opts.method, "GET")
    return Response.json(url.endsWith("/auth/v1/settings") ? settings : profiles)
  }
  await verificarAuthQA(qa, transporte(config, []))
  await assert.rejects(verificarAuthQA(qa, transporte({ ...config, mailer_autoconfirm: false }, [])))
  await assert.rejects(verificarAuthQA(qa, transporte({ ...config, external: { email: true, google: true } }, [])))
  await assert.rejects(verificarAuthQA(qa, transporte(config, [{ id: "existing" }])))
  assert.throws(() =>
    validarEntornoQA({ ...qa, VERCEL_PROJECT_ID: "prj_fEPKsUjYeaBo6FzRM6M13dIGgwB4" }, "stripe-test"),
  )
})
