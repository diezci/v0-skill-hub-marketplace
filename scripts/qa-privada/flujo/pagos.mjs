import Stripe from "stripe"
import assert from "node:assert/strict"
import { app, banco, act } from "./local.mjs"
const gateway = new Stripe(process.env.DIIME_STRIPE_SECRET_KEY, {
  host: "127.0.0.1",
  port: 3750,
  protocol: "http",
  maxNetworkRetries: 0,
  timeout: 15000,
})
export async function procesador(path, data) {
  const response = await fetch(banco + "/qa/" + path, {
    method: data ? "POST" : "GET",
    body: data ? JSON.stringify(data) : undefined,
    headers: { "content-type": "application/json" },
  })
  if (!response.ok) throw Error("Procesador local " + response.status + " en " + path.split("/")[0])
  return response.json()
}
export async function emitir(type, object, id) {
  const payload = JSON.stringify({
    id,
    object: "event",
    type,
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    data: { object },
  })
  const signature = gateway.webhooks.generateTestHeaderString({
    payload,
    secret: process.env.DIIME_STRIPE_WEBHOOK_SECRET,
  })
  const response = await fetch(app + "/api/stripe/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": signature },
    body: payload,
  })
  const result = await response.json()
  if (!response.ok || !result.received) throw Error("Webhook " + type + " " + response.status)
  return result
}
export async function cobrar(sessionId) {
  if (!sessionId?.startsWith("cs_test_")) throw Error("Se requiere sesión local")
  const data = await procesador("pay/" + sessionId, {})
  assert.equal(data.id, sessionId)
  assert.equal(data.payment_status, "paid")
  return data
}
export const confirmar = (session) =>
  emitir("checkout.session.completed", session, "evt_QA" + session.id.replaceAll("_", ""))
export async function caducar(sessionId) {
  const expired = await gateway.checkout.sessions.expire(sessionId)
  return emitir("checkout.session.expired", expired, "evt_QAexpired" + sessionId.replaceAll("_", ""))
}
export async function conciliar(sessionId) {
  const data = await cobrar(sessionId)
  return confirmar(data)
}
export async function abrir(c, t) {
  const r = await act(c, "crearPagoEscrow", [{ trabajo_id: t.id }], "/pago/" + t.id)
  if (r.error) throw Error("crearPagoEscrow: " + r.error)
  assert.ok(r.escrow?.stripe_session_id)
  assert.equal(Number(r.escrow.monto_base), Number(t.precio_acordado))
  return r.escrow.stripe_session_id
}
export async function financiar({ c, n, trabajo: t }) {
  if ((n >= 361 && n <= 380) || n >= 391) return
  let session = await abrir(c, t)

  if (t.n >= 381 && t.n <= 390) {
    await caducar(session)
    let next = await abrir(c, t)
    assert.notEqual(next, session)
    session = next
  }
  if (t.n >= 161 && t.n <= 180) {
    const [x, y] = await Promise.all([abrir(c, t), abrir(c, t)])
    assert.equal(x, session)
    assert.equal(y, session)
  }
  const paid = await cobrar(session)
  const result = await confirmar(paid)
  assert.ok(result.received)
  if (t.n % 10 === 0) {
    assert.equal((await confirmar(paid)).duplicate, true)
  }
}
