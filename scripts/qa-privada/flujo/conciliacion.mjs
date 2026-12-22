import assert from "node:assert/strict"
import { acciones, act, lote, ok, rows } from "./local.mjs"
import { procesador } from "./pagos.mjs"

const sumar = (items, campo) => items.reduce((total, x) => total + x[campo], 0)
const contar = (items, campo) =>
  items.reduce((total, x) => {
    total[x[campo]] = (total[x[campo]] || 0) + 1
    return total
  }, {})
function indice(items, campo = "id") {
  const map = new Map(items.map((item) => [item[campo], item]))
  assert.equal(map.size, items.length, "Identificador repetido en " + campo)
  return map
}

// La comprobación parte de cada cobro del procesador y se contrasta con su custodia,
// los contratos, el destino de las transferencias y los abonos y reversiones reales del simulador.
export function cotejar(ledger, escrows) {
  const { totals, sessions, intents, charges, refunds, transfers, disputes, reversals } = ledger
  const pagadas = sessions.filter((x) => x.payment_status === "paid")
  const efectivas = escrows.filter((e) => e.estado !== "cancelado")
  const custodias = indice(efectivas)
  for (const objects of [sessions, intents, charges, refunds, transfers, disputes, reversals]) {
    indice(objects)
    assert.ok(objects.every((o) => o.livemode === false && o.currency === "eur"))
  }
  assert.equal(totals.bank_open, 0)
  assert.equal(escrows.length, sessions.length)
  assert.equal(pagadas.length, efectivas.length)
  assert.equal(pagadas.length, intents.length)
  assert.equal(pagadas.length, charges.length)
  assert.equal(new Set(pagadas.map((s) => s.metadata.escrow_id)).size, pagadas.length)
  const intentsPorId = indice(intents)
  const cargos = indice(charges)
  const envios = indice(transfers, "source_transaction")
  const abonos = indice(
    refunds.filter((r) => r.status === "succeeded"),
    "charge",
  )
  const recuperaciones = indice(reversals, "transfer")
  const reclamaciones = indice(disputes, "charge")
  const fallidos = refunds.filter((r) => r.status === "failed")
  assert.equal(fallidos.length + abonos.size, refunds.length)
  for (const fallo of fallidos) assert.equal(abonos.get(fallo.charge)?.metadata.reintento_de, fallo.id)
  const operaciones = []
  for (const s of pagadas) {
    const e = custodias.get(s.metadata.escrow_id)
    assert.ok(e && e.liquidacion_estado === "completada")
    const pi = intentsPorId.get(s.payment_intent)
    const cargo = cargos.get(pi.latest_charge)
    assert.ok(s.status === "complete" && pi.status === "succeeded" && cargo.paid)
    assert.equal(s.id, e.stripe_session_id)
    assert.equal(pi.metadata.escrow_id, e.id)
    assert.equal(s.metadata.trabajo_id, e.trabajo_id)
    assert.equal(s.metadata.hito_id ?? null, e.hito_id)
    assert.equal(cargo.payment_intent, pi.id)
    assert.equal(cargo.id, e.stripe_charge_id)
    assert.equal(pi.amount_received, e.cobrado)
    assert.equal(s.amount_total, e.cobrado)
    assert.equal(cargo.amount, e.cobrado)
    assert.equal(cargo.amount_refunded, e.devuelto)
    const abono = abonos.get(cargo.id)
    const envio = envios.get(cargo.id)
    const recuperacion = recuperaciones.get(envio?.id)
    const disputa = reclamaciones.get(cargo.id)
    assert.equal(abono?.id ?? null, e.stripe_refund_id)
    assert.equal(envio?.id ?? null, e.stripe_transfer_id)
    for (const mov of [abono, envio].filter(Boolean)) {
      assert.equal(mov.metadata.escrow_id, e.id)
      assert.equal(mov.metadata.trabajo_id, e.trabajo_id)
      assert.equal(mov.metadata.liquidacion_operacion_id, e.liquidacion_operacion_id)
      if (e.hito_id) assert.equal(mov.metadata.hito_id, e.hito_id)
    }
    if (envio) {
      assert.equal(envio.destination, "acct_QAlocal" + e.profesional_id.replaceAll("-", ""))
      assert.equal(envio.destination, s.metadata.proveedor_stripe_account_id)
      assert.equal(envio.transfer_group, pi.transfer_group)
      assert.equal(envio.amount_reversed, recuperacion?.amount ?? 0)
    }
    const contracargo = disputa?.status === "lost" ? disputa.amount : 0
    const revertido = recuperacion?.amount ?? 0
    assert.equal(abono?.amount ?? 0, e.devuelto)
    assert.equal(envio?.amount ?? 0, e.proveedor)
    assert.equal(e.cobrado, e.devuelto + e.proveedor + e.retenido)
    assert.equal(contracargo, recuperacion ? e.cobrado : 0)
    assert.equal(revertido, contracargo ? e.proveedor : 0)
    const neto = e.proveedor - revertido
    const plataforma = e.retenido + revertido - contracargo
    assert.equal(e.cobrado, e.devuelto + contracargo + neto + plataforma)
    assert.ok(neto >= 0 && plataforma >= 0)
    operaciones.push({ ...e, revertido, neto, plataforma, contracargo })
  }
  for (const [campo, key] of Object.entries({
    cobrado: "paid",
    devuelto: "refunded",
    proveedor: "transferred",
    revertido: "reversed",
    contracargo: "bank_lost",
    plataforma: "after_bank_losses",
  })) {
    assert.equal(sumar(operaciones, campo), totals[key])
  }
  const caducadas = escrows.filter((e) => e.estado === "cancelado")
  const sesiones = indice(sessions)
  assert.ok(caducadas.every((e) => !e.stripe_charge_id && sesiones.get(e.stripe_session_id)?.status === "expired"))
  return operaciones
}

async function historial({ c, p, n, trabajo: t }, estado, entrega, neto) {
  const solicitudes = ok(await act(c, "obtenerSolicitudesPorUsuario", [], "/mis-solicitudes"))
  const trabajos = ok(await act(p, "obtenerMisTrabajos", [], "/mis-trabajos"))
  assert.equal(trabajos.length, 1)
  const cliente = solicitudes.find((s) => s.id === t.solicitud_id)?.trabajo
  const profesional = trabajos[0]
  for (const vista of [cliente, profesional]) {
    assert.equal(vista.estado, estado)
    for (const key of ["id", "cliente_id", "profesional_id", "precio_acordado", "modalidad_pago"])
      assert.equal(vista[key], t[key])
    assert.ok(!("notas_privadas_proveedor" in vista))
    assert.ok(!JSON.stringify(vista).includes("stripe_transfer_reversal_id"))
  }
  assert.equal(cliente.mensaje_entrega, entrega?.mensaje ?? null)
  assert.deepEqual(cliente.archivos_entrega, entrega?.archivos ?? [])
  if (entrega?.mensaje) assert.ok(!cliente.actualizaciones.some((x) => x.mensaje === entrega.mensaje))
  const pago = profesional.transaccion_escrow
  const ingreso =
    n > 400 ? profesional.cobros_hitos_proveedor.liquidado_centimos : Math.round((pago?.pago_neto_proveedor ?? 0) * 100)
  assert.equal(ingreso, neto)
  assert.equal(!!pago?.transferencia_revertida, n >= 136 && n <= 140)
}

export async function conciliar(casos) {
  const trabajos = indice(rows("select id,estado from trabajos"))
  const entregas = indice(
    rows(
      "select distinct on(trabajo_id) trabajo_id,mensaje,archivos from actualizaciones_trabajo where tipo='entrega' and hito_id is null order by trabajo_id,created_at desc,id desc",
    ),
    "trabajo_id",
  )
  const disputas = rows("select estado from disputas")
  const hitos = rows("select id,estado,importe_centimos from trabajos_hitos where activo")
  const fases = indice(hitos)
  const escrows =
    rows(`select id,trabajo_id,hito_id,cliente_id,profesional_id,estado,liquidacion_estado,liquidacion_operacion_id,
    stripe_session_id,stripe_charge_id,stripe_transfer_id,stripe_refund_id,
    round(monto*100)::int cobrado,round(monto_reembolsado*100)::int devuelto,round(pago_neto_proveedor*100)::int proveedor,
    round(retencion_plataforma*100)::int retenido,round(monto_base*100)::int base from transacciones_escrow`)
  const ledger = await procesador("ledger")
  const movimientos = cotejar(ledger, escrows)
  assert.equal(trabajos.size, casos.length)
  assert.ok(disputas.every((d) => ["resuelta", "retirada"].includes(d.estado)))
  assert.ok(hitos.every((h) => ["completado", "cancelado"].includes(h.estado)))
  assert.equal(hitos.length, casos.filter((t) => t.n > 400).length * 2)
  await lote("Historial y netos", casos, async (caso) => {
    const { n, trabajo: t } = caso
    const { estado } = trabajos.get(t.id)
    assert.ok(["cancelado", "completado", "rechazado"].includes(estado))
    const pagos = movimientos.filter((e) => e.trabajo_id === t.id)
    const sinCobro = (n >= 361 && n <= 370) || (n >= 371 && n <= 380 && n % 2 === 1)
    assert.equal(pagos.length, n > 400 ? 2 : sinCobro ? 0 : 1)
    if (!sinCobro) assert.equal(sumar(pagos, "base"), Math.round(t.precio_acordado * 100))
    for (const pago of pagos) {
      assert.equal(pago.profesional_id, t.profesional_id)
      assert.equal(pago.cliente_id, t.cliente_id)
      if (n > 400) assert.equal(pago.base, fases.get(pago.hito_id).importe_centimos)
      if (n >= 391 && n <= 400) assert.equal(pago.devuelto, pago.cobrado)
    }
    await historial(caso, estado, entregas.get(t.id), sumar(pagos, "neto"))
  })
  const [totales] = rows(`select (select count(*) from solicitudes) solicitudes, (select count(*) from ofertas) ofertas,
 (select count(*) from reseñas) resenas,(select count(*) from incidencias) incidencias,
 (select count(*) from solicitudes_verificacion_profesional where estado='verificado') acreditaciones,
 (select count(*) from actualizaciones_trabajo where tipo='entrega') entregas`)
  assert.equal(totales.solicitudes, casos.length)
  assert.equal(totales.ofertas, casos.length * 2)
  assert.equal(totales.acreditaciones, casos.length)
  assert.equal(totales.resenas, casos.filter((t) => t.n <= 50).length)
  assert.equal(totales.incidencias, casos.filter((t) => t.n <= 30).length)
  const escenarios = contar(casos, "escenario")
  const estados = contar([...trabajos.values()], "estado")
  const disputasPorEstado = contar(disputas, "estado")
  if (casos.length === 1000) {
    assert.equal(Object.keys(escenarios).length, 28)
    assert.deepEqual(estados, { completado: 780, cancelado: 160, rechazado: 60 })
    assert.deepEqual(disputasPorEstado, { resuelta: 260, retirada: 20 })
    assert.equal(movimientos.length, 1170)
    assert.equal(entregas.size, 550)
    assert.equal(ledger.transfers.length, 980)
    assert.equal(ledger.reversals.length, 10)
    assert.equal(ledger.refunds.filter((r) => r.status === "succeeded").length, 270)
  }
  const centimos = Object.fromEntries(
    ["cobrado", "devuelto", "contracargo", "revertido", "neto", "plataforma"].map((k) => [k, sumar(movimientos, k)]),
  )
  return {
    ...totales,
    clientes: casos.length,
    profesionales: casos.length,
    usuarios: casos.length * 2,
    contratos: casos.length,
    escenarios,
    estados,
    hitos: contar(hitos, "estado"),
    disputas: disputasPorEstado,
    historiales: casos.length * 2,
    netos_verificados: casos.length,
    entregas_pago_unico: entregas.size,
    cobros: movimientos.length,
    caducados: escrows.length - movimientos.length,
    transferencias: ledger.transfers.length,
    reembolsos: contar(ledger.refunds, "status"),
    reversiones: ledger.reversals.length,
    centimos_eur: centimos,
    descuadre_centimos:
      centimos.cobrado - centimos.devuelto - centimos.contracargo - centimos.neto - centimos.plataforma,
    acciones,
  }
}
