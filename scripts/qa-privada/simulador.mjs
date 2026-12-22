/** Local payment-provider double for Diime's isolated QA database.
 * No external network calls. All money amounts are integer EUR cents.
 * Mutations replay from an append-only journal after an emulator restart.
 */
import http from "node:http"
import fs from "node:fs"
import { createRequire } from "node:module"
import { randomUUID } from "node:crypto"
const require = createRequire(import.meta.url)
const qs = require(require.resolve("qs", { paths: [require.resolve("stripe")] }))
const key = process.env.DIIME_STRIPE_SECRET_KEY
if (process.env.DIIME_PRIVATE_QA !== "simulator" || !/^sk_test_local_[a-f0-9]{64}$/.test(key || ""))
  throw Error("Se requiere una clave local efímera")
const journal = ".build/qa-privada/stripe-local-events.jsonl"
const host = "127.0.0.1",
  port = 3750
const tables = [
  "accounts",
  "sessions",
  "intents",
  "charges",
  "refunds",
  "transfers",
  "reversals",
  "disputes",
  "transactions",
  "plans",
  "refundModes",
]
const db = Object.fromEntries(tables.map((t) => [t, new Map()]))
const keys = new Map()
function commit(e, replay = false) {
  if (!replay) fs.appendFileSync(journal, JSON.stringify(e) + "\n", { mode: 0o600 })
  for (const [table, obj] of e.data) db[table].set(obj.id, obj)
  if (e.key) keys.set(e.key, { fingerprint: e.fingerprint, body: e.body })
}
if (fs.existsSync(journal))
  for (const line of fs.readFileSync(journal, "utf8").split("\n")) if (line) commit(JSON.parse(line), true)
const list = (t) => Array.from(db[t].values())
const now = () => Math.floor(Date.now() / 1000)
const uid = (prefix) => prefix + "QAlocal" + randomUUID().replaceAll("-", "")
const own = (o, k) => Object.hasOwn(o, k)
function check(valid, message = "Invalid local test request", code = "parameter_invalid", status = 400) {
  if (!valid) throw Object.assign(new Error(message), { code, status })
}
function get(t, id) {
  const value = db[t].get(id)
  check(value, "No local test object for " + t, "resource_missing", 404)
  return value
}
function integer(v) {
  const n = Number(v)
  check(Number.isSafeInteger(n) && n > 0, "Expected positive cents or quantity")
  return n
}
function obj(object, prefix, values) {
  return { id: uid(prefix), object, created: now(), livemode: false, ...values }
}
function account(id, pid) {
  check(/^acct_QAlocal[a-zA-Z0-9]+$/.test(id), "Expected local account ID")
  const compact = id.slice("acct_QAlocal".length)
  const owner =
    pid ??
    compact.replace(/^([a-f0-9]{8})([a-f0-9]{4})([a-f0-9]{4})([a-f0-9]{4})([a-f0-9]{12})$/i, "$1-$2-$3-$4-$5")
  check(/^[a-f0-9-]{36}$/i.test(owner), "Unknown owner of local account")
  return {
    object: "account",
    id,
    created: now(),
    country: "ES",
    default_currency: "eur",
    type: "express",
    business_type: "individual",
    metadata: { diime_profesional_id: owner, diime_proveedor_tipo: "personal" },
    details_submitted: true,
    payouts_enabled: true,
    charges_enabled: true,
    capabilities: { transfers: "active", card_payments: "active" },
    requirements: {
      currently_due: [],
      past_due: [],
      eventually_due: [],
      disabled_reason: null,
      pending_verification: [],
    },
    settings: { payouts: { schedule: { interval: "daily" } } },
  }
}
const acct = (id) => db.accounts.get(id) ?? account(id)
const sum = (values, f) => values.reduce((s, v) => s + f(v), 0)
const eur = "eur"
function totals() {
  const paid = sum(list("charges"), (x) => x.amount)
  const refunded = sum(
    list("refunds").filter((x) => x.status === "succeeded"),
    (x) => x.amount,
  )
  const transferred = sum(list("transfers"), (x) => x.amount)
  const reversed = sum(list("reversals"), (x) => x.amount)
  const checkoutFees = sum(
    list("sessions").filter((x) => x.payment_status === "paid" && x.metadata.comision_cliente !== undefined),
    (x) => Math.round(Number(x.metadata.comision_cliente) * 100),
  )
  const providerFees = sum(
    list("sessions").filter((x) => x.payment_status === "paid" && x.metadata.comision_proveedor !== undefined),
    (x) => Math.round(Number(x.metadata.comision_proveedor) * 100),
  )
  const bank_lost = sum(
    list("disputes").filter((x) => x.status === "lost"),
    (x) => x.amount,
  )
  const bank_open = sum(
    list("disputes").filter((x) => !["won", "lost"].includes(x.status)),
    (x) => x.amount,
  )
  return {
    currency: eur,
    unit: "cents",
    bank_lost,
    bank_open,
    after_bank_losses: paid - refunded - transferred + reversed - bank_lost,
    counts: Object.fromEntries(tables.map((t) => [t, db[t].size])),
    paid,
    refunded,
    transferred,
    reversed,
    remaining: paid - refunded - transferred + reversed,
    single_payment_quoted_client_fees: checkoutFees,
    single_payment_quoted_provider_fees: providerFees,
    processor_fees_simulated: false,
  }
}
function collection(path, arr, q) {
  const start = q.starting_after ? arr.findIndex((x) => x.id === q.starting_after) + 1 : 0,
    limit = Math.max(1, Math.min(100, Number(q.limit || 10)))
  return { object: "list", data: arr.slice(start, start + limit), has_more: start + limit < arr.length, url: path }
}
function transaction(source, amount, type) {
  return obj("balance_transaction", "txn_", {
    type,
    source,
    amount,
    currency: eur,
    fee: 0,
    net: amount,
    available_on: now(),
    status: "available",
    reporting_category: type,
  })
}
function dispatch(method, path, b, key) {
  const post = method === "POST"
  const fingerprint = JSON.stringify([method, path, b])
  if (key && post && keys.has(key)) {
    const prev = keys.get(key)
    check(
      prev.fingerprint === fingerprint,
      "Mismatched parameters for local idempotency key",
      "idempotency_error",
      409,
    )
    return prev.body
  }
  const save = (body, ...data) => {
    commit({
      data,
      key: key || undefined,
      fingerprint: key ? fingerprint : undefined,
      body: key ? structuredClone(body) : undefined,
    })
    return body
  }
  let m
  if (path === "/qa/totals") return totals()
  if (path === "/qa/ledger")
    return {
      totals: totals(),
      ...Object.fromEntries(
        tables
          .filter((t) => !["plans", "transactions", "accounts"].includes(t))
          .map((t) => [t, list(t).map(({ client_secret, ...o }) => o)]),
      ),
    }
  if ((m = path.match(/^\/qa\/refund-mode\/([^/]+)$/)) && post) {
    const intent = get("intents", m[1])
    check(["pending", "failed", "succeeded"].includes(b.status))
    const mode = { id: intent.id, status: b.status }
    return save(mode, ["refundModes", mode])
  }
  if ((m = path.match(/^\/qa\/refund\/([^/]+)$/)) && post) {
    const before = get("refunds", m[1])
    if (before.status === b.status) return before
    check(before.status === "pending" && ["succeeded", "failed", "canceled"].includes(b.status))
    const refund = { ...before, status: b.status }
    if (b.status !== "succeeded") {
      refund.failure_reason = "declined"
      return save(refund, ["refunds", refund])
    }
    const ch = get("charges", before.charge)
    const amount_refunded = ch.amount_refunded + before.amount
    const tx = transaction(refund.id, -refund.amount, "refund")
    refund.balance_transaction = tx.id
    return save(
      refund,
      ["refunds", refund],
      ["charges", { ...ch, amount_refunded, refunded: ch.amount === amount_refunded }],
      ["transactions", tx],
    )
  }
  if (path === "/qa/accounts" && post) {
    const a = account(b.id, b.profesional_id)
    if (db.accounts.has(a.id))
      check(acct(a.id).metadata.diime_profesional_id === b.profesional_id, "Local account owner mismatch")
    return save(a, ["accounts", a])
  }
  if ((m = path.match(/^\/qa\/pay\/([^/]+)$/)) && post) {
    const s = get("sessions", m[1])
    if (s.payment_status === "paid") return s
    check(s.status === "open" && s.expires_at > now(), "Checkout is not open")
    const plan = get("plans", s.id)
    const pi = obj("payment_intent", "pi_", {
      currency: eur,
      amount: s.amount_total,
      amount_received: s.amount_total,
      amount_capturable: 0,
      status: "succeeded",
      metadata: plan.metadata,
      transfer_group: plan.transfer_group,
    })
    const ch = obj("charge", "ch_", {
      amount: s.amount_total,
      currency: eur,
      payment_intent: pi.id,
      status: "succeeded",
      captured: true,
      paid: true,
      amount_captured: s.amount_total,
      amount_refunded: 0,
      refunded: false,
      disputed: false,
      metadata: plan.metadata,
      transfer_group: plan.transfer_group,
    })
    const tx = transaction(ch.id, ch.amount, "charge")
    pi.latest_charge = ch.id
    ch.balance_transaction = tx.id
    const paid = { ...s, status: "complete", payment_status: "paid", payment_intent: pi.id }
    return save(paid, ["sessions", paid], ["intents", pi], ["charges", ch], ["transactions", tx])
  }
  if ((m = path.match(/^\/qa\/dispute\/([^/]+)$/)) && post) {
    const ch = get("charges", m[1])
    const prior = list("disputes").find((d) => d.charge === ch.id)
    const status = b.status || "needs_response"
    check(["needs_response", "won", "lost", "under_review"].includes(status))
    const d = prior
      ? { ...prior, status }
      : obj("dispute", "du_", {
          charge: ch.id,
          payment_intent: ch.payment_intent,
          status,
          currency: eur,
          amount: ch.amount,
          reason: "fraudulent",
          evidence_details: { due_by: now() + 604800 },
          metadata: {},
        })
    return save(d, ["disputes", d], ["charges", { ...ch, disputed: true }])
  }
  if ((m = path.match(/^\/v1\/accounts\/([^/]+)$/)) && !post) return acct(m[1])
  if (path === "/v1/accounts" && post) {
    const a = account(uid("acct_"), b.metadata?.diime_profesional_id)
    return save(a, ["accounts", a])
  }
  if (path === "/v1/checkout/sessions" && post) {
    const items = Object.values(b.line_items || {})
    check(
      b.mode === "payment" && items.length > 0 && items.every((x) => x.price_data.currency.toLowerCase() === eur),
      "Only EUR local checkout",
    )
    const total = sum(items, (x) => integer(x.price_data.unit_amount) * integer(x.quantity || 1))
    check(Number.isSafeInteger(total) && total >= 50, "Invalid checkout amount")
    const id = uid("cs_test_")
    const s = {
      id,
      object: "checkout.session",
      status: "open",
      payment_status: "unpaid",
      payment_intent: null,
      mode: "payment",
      metadata: b.metadata ?? {},
      client_secret: id + "_secret_localQA",
      amount_total: total,
      amount_subtotal: total,
      currency: eur,
      ui_mode: b.ui_mode,
      created: now(),
      expires_at: Number(b.expires_at || now() + 86400),
      livemode: false,
      url: null,
    }
    const plan = {
      id,
      metadata: b.payment_intent_data?.metadata ?? {},
      transfer_group: b.payment_intent_data?.transfer_group,
    }
    return save(s, ["sessions", s], ["plans", plan])
  }
  if ((m = path.match(/^\/v1\/checkout\/sessions\/([^/]+)\/expire$/)) && post) {
    const s = get("sessions", m[1])
    check(s.status === "open", "Only open sessions can expire")
    const expired = { ...s, status: "expired" }
    return save(expired, ["sessions", expired])
  }
  if ((m = path.match(/^\/v1\/transfers\/([^/]+)\/reversals$/))) {
    const tr = get("transfers", m[1])
    if (!post)
      return collection(
        path,
        list("reversals").filter((x) => x.transfer === tr.id),
        b,
      )
    const amount = integer(b.amount || tr.amount)
    check(amount + tr.amount_reversed <= tr.amount, "Reversal exceeds transfer")
    const rv = obj("transfer_reversal", "trr_", {
      transfer: tr.id,
      currency: eur,
      amount,
      metadata: b.metadata ?? {},
    })
    const amount_reversed = tr.amount_reversed + amount
    return save(
      rv,
      ["reversals", rv],
      ["transfers", { ...tr, amount_reversed, reversed: amount_reversed === tr.amount }],
      ["transactions", transaction(rv.id, amount, "transfer_refund")],
    )
  }
  if ((path === "/v1/refunds" || path === "/v1/transfers") && post) {
    const refund = path.endsWith("refunds")
    const chargeId = refund ? b.charge || get("intents", b.payment_intent).latest_charge : b.source_transaction
    const ch = get("charges", chargeId)
    const amount = integer(b.amount)
    const moved = sum(
      list("transfers").filter((t) => t.source_transaction === chargeId),
      (t) => t.amount - t.amount_reversed,
    )
    const reserved = sum(
      list("refunds").filter((r) => r.charge === ch.id && r.status === "pending"),
      (r) => r.amount,
    )
    check(
      ch.amount_refunded + reserved + amount + moved <= ch.amount,
      "Sum of transfers and refunds exceeds captured amount",
      "amount_too_large",
    )
    if (refund) {
      const re = obj("refund", "re_", {
        amount,
        currency: eur,
        metadata: b.metadata ?? {},
        payment_intent: ch.payment_intent,
        charge: chargeId,
        reason: b.reason,
        status: "succeeded",
      })
      const mode = db.refundModes.get(ch.payment_intent)
      if (mode && mode.status !== "succeeded") {
        re.status = mode.status
        if (re.status === "failed") re.failure_reason = "declined"
        return save(re, ["refunds", re], ["refundModes", { ...mode, status: "succeeded" }])
      }
      const amount_refunded = ch.amount_refunded + amount
      const tx = transaction(re.id, -amount, "refund")
      re.balance_transaction = tx.id
      return save(
        re,
        ["refunds", re],
        ["charges", { ...ch, amount_refunded, refunded: ch.amount === amount_refunded }],
        ["transactions", tx],
      )
    }
    check(
      b.currency === eur && acct(b.destination).payouts_enabled && ch.transfer_group === b.transfer_group,
      "Transfer destination, currency or group mismatch",
    )
    const tr = obj("transfer", "tr_", {
      amount,
      currency: eur,
      metadata: b.metadata ?? {},
      source_transaction: chargeId,
      destination: b.destination,
      transfer_group: b.transfer_group,
      amount_reversed: 0,
      reversed: false,
    })
    const tx = transaction(tr.id, -amount, "transfer")
    tr.balance_transaction = tx.id
    return save(tr, ["transfers", tr], ["transactions", tx])
  }
  if (path === "/v1/balance")
    return {
      object: "balance",
      livemode: false,
      available: [{ amount: totals().remaining, currency: eur }],
      pending: [],
    }
  if (path === "/v1/balance_settings")
    return { object: "balance_settings", payments: { payouts: { schedule: { interval: "daily" } } } }
  if (path === "/v1/payouts") return collection(path, [], b)
  if (
    (m = path.match(
      /^\/v1\/(checkout\/sessions|payment_intents|charges|disputes|refunds|transfers|balance_transactions)(?:\/([^/]+))?$/,
    )) &&
    !post
  ) {
    const table =
      { "checkout/sessions": "sessions", payment_intents: "intents", balance_transactions: "transactions" }[
        m[1]
      ] || m[1]
    if (m[2]) {
      const record = get(table, m[2])
      if (b.expand?.includes("latest_charge") && record.latest_charge)
        return { ...record, latest_charge: get("charges", record.latest_charge) }
      return record
    }
    const arr = list(table)
      .reverse()
      .filter(
        (x) =>
          ["payment_intent", "charge", "transfer_group", "destination", "source_transaction"].every(
            (k) => !own(b, k) || b[k] === x[k],
          ) &&
          (!b.created?.lte || x.created <= +b.created.lte),
      )
    return collection(path, arr, b)
  }
  check(false, "Unsupported local payment method/path: " + method + " " + path, "resource_missing", 404)
}
const server = http.createServer(async (req, res) => {
  res.setHeader("content-type", "application/json")
  res.setHeader("request-id", uid("req_"))
  let path = ""
  try {
    check(
      req.headers.host === host + ":" + port && !req.headers.origin,
      "Local QA requests only",
      "forbidden",
      403,
    )
    const url = new URL(req.url, "http://127.0.0.1:" + port)
    path = url.pathname
    if (path.startsWith("/v1/"))
      check(req.headers.authorization === "Bearer " + key, "Only local QA token accepted", "api_key_invalid", 401)
    let body = ""
    for await (const buf of req) {
      body += buf
      check(body.length < 2e6)
    }
    let b =
      req.method === "GET"
        ? qs.parse(url.search.slice(1))
        : body.startsWith("{")
          ? JSON.parse(body)
          : qs.parse(body)
    if (b.customer_email) delete b.customer_email
    const response = dispatch(req.method, path, b, req.headers["idempotency-key"])
    res.end(JSON.stringify(response))
  } catch (err) {
    console.warn(req.method, path, err.status || 500, err.message)
    res.statusCode = err.status || 500
    res.end(
      JSON.stringify({
        error: { message: err.message, type: "invalid_request_error", code: err.code || "local_error" },
      }),
    )
  }
})
server.listen(port, host, () => console.log("Local payment emulator ready", host, port))
