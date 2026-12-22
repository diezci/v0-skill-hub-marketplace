import assert from "node:assert/strict"
import { act, db, leer } from "./local.mjs"
import { emitir, procesador as gateway } from "./pagos.mjs"
const job = (id) =>
  leer(
    db
      .from("trabajos")
      .select(
        "estado,profesional_id,cliente_id,cancelacion_revision,cancelacion_estado,cancelacion_aceptada_por,pago_bloqueado",
      )
      .eq("id", id)
      .single(),
  )
const cash = (id) =>
  leer(
    db
      .from("transacciones_escrow")
      .select(
        "id,estado,liquidacion_estado,stripe_charge_id,stripe_payment_intent_id,stripe_transfer_id,stripe_refund_id,stripe_refund_status,stripe_disputa_id,liquidacion_operacion_id,monto,monto_base,comision_cliente,pago_neto_proveedor,retencion_plataforma,monto_reembolsado",
      )
      .eq("trabajo_id", id)
      .single(),
  )
const bank = (id) =>
  leer(
    db
      .from("disputas")
      .select(
        "id,estado,escrow_id,origen,stripe_disputa_id,stripe_disputa_estado,stripe_disputa_importe,contracargo_conciliacion,stripe_transfer_reversal_id,resuelto_por",
      )
      .eq("trabajo_id", id)
      .eq("origen", "stripe")
      .maybeSingle(),
  )
const getMoney = (v) => {
  assert.ok(v != null && Number.isFinite(Number(v)))
  return Math.round(Number(v) * 100)
}
const evt = (type, payload, suffix) => emitir(type, payload, "evt_QAlocal" + payload.id.replaceAll("_", "") + suffix)

export async function resolverBanco({ c, p, trabajo: t }, admin) {
  const { id, n } = t
  const mode = n <= 135 ? "won" : n <= 140 ? "lost" : n <= 255 ? "failed" : "pending"
  const escenario = {
    won: "contracargo_ganado",
    lost: "contracargo_perdido_con_reversion",
    failed: "reembolso_fallido_reintentado",
    pending: "reembolso_pendiente_confirmado",
  }[mode]
  const r = {}
  const invoke = async (actor, action, params, mayFail = false) => {
    const path =
      actor === admin
        ? action === "conciliarContracargoAdmin"
          ? "/admin/disputas"
          : "/admin/pagos"
        : actor === c
          ? "/mis-solicitudes"
          : "/mis-trabajos"
    const result = await act(actor, action, params, path)
    if (result.error && !mayFail) throw Error(action + ": " + result.error)
    return result
  }

  let [j, e, d] = await Promise.all([job(id), cash(id), bank(id)])
  assert.equal(j.cliente_id, t.cliente_id)
  assert.equal(j.profesional_id, t.profesional_id)
  assert.ok(
    e.stripe_charge_id?.startsWith("ch_QAlocal") && e.stripe_payment_intent_id?.startsWith("pi_QAlocal"),
    "Falta el cobro de prueba",
  )
  r.cobro_centimos = getMoney(e.monto)

  if (n <= 140) {
    const lost = mode === "lost"
    assert.ok(!d)
    if (j.estado === "en_progreso") {
      await invoke(p, "marcarTrabajoEntregado", [
        id,
        "Trabajo completado según las condiciones pactadas. Se adjunta el resumen final de la intervención.",
        [],
      ])
      j = await job(id)
    }

    if (lost && j.estado !== "completado") {
      await invoke(c, "confirmarTrabajoCompletado", [id])
      j = await job(id)
      e = await cash(id)
    }
    assert.equal(Boolean(e.stripe_transfer_id), lost)

    const dispute = await gateway("dispute/" + e.stripe_charge_id, { status: "needs_response" })
    assert.match(dispute.id, /^du_[a-zA-Z0-9]+$/)
    await evt("charge.dispute.created", dispute, "start")
    d = await bank(id)
    assert.equal(d.escrow_id, e.id)
    assert.equal(d.stripe_disputa_importe, r.cobro_centimos)
    assert.equal(d.stripe_disputa_estado, "needs_response")
    j = await job(id)
    e = await cash(id)
    r.bloqueado = j.estado === "en_disputa" && j.pago_bloqueado && e.stripe_disputa_id === d.stripe_disputa_id
    assert.ok(r.bloqueado)
    const gate = await invoke(admin, "conciliarContracargoAdmin", [d.id, d.stripe_disputa_id], true)
    assert.ok(gate.error, "Conciliación antes del cierre")

    const resolution = await gateway("dispute/" + e.stripe_charge_id, { status: mode })
    assert.equal(resolution.id, d.stripe_disputa_id)
    await evt("charge.dispute.closed", resolution, "close")
    r.evento_duplicado_ignorado = (await evt("charge.dispute.closed", resolution, "close")).duplicate === true
    assert.ok(r.evento_duplicado_ignorado)
    d = await bank(id)
    assert.equal(d.stripe_disputa_estado, mode)
    if (d.estado !== "resuelta") {
      assert.equal((await job(id)).pago_bloqueado, true)
      await invoke(admin, "conciliarContracargoAdmin", [d.id, d.stripe_disputa_id])
    }
    await invoke(admin, "conciliarContracargoAdmin", [d.id, d.stripe_disputa_id])
    d = await bank(id)
    j = await job(id)
    e = await cash(id)
    assert.equal(d.estado, "resuelta")
    assert.equal(d.contracargo_conciliacion?.estado, "completada")
    assert.equal(d.resuelto_por, admin.id)
    assert.equal(j.pago_bloqueado, false)
    assert.equal(e.stripe_disputa_id, null)
    if (!lost && j.estado !== "completado") {
      await invoke(c, "confirmarTrabajoCompletado", [id])
      j = await job(id)
      e = await cash(id)
    }

    assert.equal(j.estado, "completado")
    assert.equal(e.liquidacion_estado, "completada")
    const ledger = await gateway("ledger")
    const sent = ledger.transfers.filter((x) => x.source_transaction === e.stripe_charge_id)
    const reversals = ledger.reversals.filter((x) => x.transfer === e.stripe_transfer_id)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].amount, getMoney(e.pago_neto_proveedor))
    assert.equal(sent[0].id, e.stripe_transfer_id)
    assert.equal(ledger.refunds.filter((x) => x.charge === e.stripe_charge_id).length, 0)
    assert.equal(reversals.length, lost ? 1 : 0)
    assert.equal(d.stripe_transfer_reversal_id, reversals[0]?.id || null)
    if (lost) assert.equal(reversals[0]?.amount, sent[0].amount)
    r.transferido_centimos = sent[0].amount
    r.revertido_centimos = reversals[0]?.amount || 0
    r.contracargo_centimos = lost ? r.cobro_centimos : 0
    r.neto_proveedor_centimos = r.transferido_centimos - r.revertido_centimos
    r.comision_efectiva_centimos = r.cobro_centimos - r.contracargo_centimos - r.neto_proveedor_centimos
    assert.equal(r.comision_efectiva_centimos, lost ? 0 : getMoney(e.retencion_plataforma))
  } else {
    const failed = mode === "failed"
    assert.ok(!e.stripe_refund_id)
    if (!j.cancelacion_estado)
      await invoke(c, "solicitarCancelacion", [
        id,
        "La fecha de ejecución ya no es viable. Acordamos cancelar el trabajo.",
      ])
    j = await job(id)
    assert.equal(j.cancelacion_estado, "pendiente")
    await gateway("refund-mode/" + e.stripe_payment_intent_id, { status: mode })
    const first = await invoke(p, "responderCancelacion", [id, true, "", [], j.cancelacion_revision], true)

    assert.ok(first.error)
    j = await job(id)
    e = await cash(id)
    assert.equal(e.stripe_refund_status, mode)
    assert.ok(e.stripe_refund_id)

    r.aceptacion_registrada = !!j.cancelacion_aceptada_por
    assert.notEqual(j.estado, "cancelado")
    assert.ok(j.pago_bloqueado && r.aceptacion_registrada)
    r.id_inicial = e.stripe_refund_id
    r.operacion_inicial = e.liquidacion_operacion_id
    r.importe_previsto_centimos = getMoney(e.monto_reembolsado)

    const initial = (await gateway("ledger")).refunds.find((x) => x.id === r.id_inicial)
    assert.ok(initial)

    if (failed) {
      await evt("refund.failed", initial, "failed")
      const retry = await invoke(admin, "reintentarReembolsoAdmin", [e.id, initial.id])
      assert.ok(retry.success)
      const late = await evt("refund.failed", initial, "late")
      assert.ok(late.received)
      const duplicate = await invoke(admin, "reintentarReembolsoAdmin", [e.id, initial.id], true)
      r.reintento_obsoleto_bloqueado = !!duplicate.error
      assert.ok(r.reintento_obsoleto_bloqueado)
    } else {
      const block = await invoke(admin, "reintentarReembolsoAdmin", [e.id, initial.id], true)
      r.reintento_pendiente_bloqueado = !!block.error
      assert.ok(r.reintento_pendiente_bloqueado)
      const success = await gateway("refund/" + initial.id, { status: "succeeded" })
      await evt("refund.updated", success, "updated")
      r.evento_duplicado_ignorado = (await evt("refund.updated", success, "updated")).duplicate === true
      assert.ok(r.evento_duplicado_ignorado)
    }

    e = await cash(id)
    j = await job(id)

    assert.equal(j.estado, "cancelado")
    assert.equal(e.liquidacion_estado, "completada")
    assert.equal(e.stripe_refund_status, "succeeded")
    assert.equal(e.stripe_transfer_id, null)
    assert.equal(e.liquidacion_operacion_id, r.operacion_inicial)
    const ledger = await gateway("ledger")
    const refunds = ledger.refunds.filter((x) => x.charge === e.stripe_charge_id)
    assert.equal(refunds.length, failed ? 2 : 1)
    const completed = refunds.filter((x) => x.status === "succeeded")
    assert.equal(completed.length, 1)
    assert.equal(completed[0].id, e.stripe_refund_id)
    assert.equal(completed[0].amount, r.importe_previsto_centimos)
    assert.equal(completed[0].amount, getMoney(e.monto_reembolsado))
    assert.equal(completed[0].amount, getMoney(e.monto_base))
    if (failed) assert.equal(completed[0].metadata.reintento_de, r.id_inicial)
    r.devuelto_centimos = completed[0].amount
    r.comision_efectiva_centimos = getMoney(e.retencion_plataforma)
    assert.equal(r.devuelto_centimos + r.comision_efectiva_centimos, r.cobro_centimos)
  }
  return escenario
}
