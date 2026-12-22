import assert from "node:assert/strict"
import { act, db, leer } from "./local.mjs"
import { conciliar } from "./pagos.mjs"
const cents = (x) => Math.round(Number(x) * 100)
const limite = "Queda revisado el acabado junto a la ventana. ".repeat(120).slice(0, 3999) + " X"
const valido = limite.slice(0, 3999) + "X"
assert.equal(limite.length, 4001)
assert.equal(valido.trim().length, 4000)
const tipo = (n) =>
  n <= 440
    ? "normal"
    : n <= 460
      ? "cambios"
      : n <= 470
        ? "reintento"
        : n <= 480
          ? "cancelacion"
          : n <= 490
            ? "parcial"
            : n <= 495
              ? "cliente"
              : "proveedor"
const one = (tabla, id, campos) => leer(db.from(tabla).select(campos).eq("id", id).single())
const fases = (id) =>
  leer(
    db
      .from("trabajos_hitos")
      .select("id,orden,estado,importe_centimos,comision_cliente_centimos,comision_proveedor_centimos")
      .eq("trabajo_id", id)
      .eq("activo", true)
      .order("orden"),
  )
const empleo = (id) => one("trabajos", id, "id,estado,cancelacion_revision,cancelacion_estado,pago_bloqueado")
const pagos = (id) =>
  leer(
    db
      .from("transacciones_escrow")
      .select(
        "id,trabajo_id,hito_id,estado,monto,monto_base,comision_cliente,comision_proveedor_original,liquidacion_estado,stripe_transfer_id,stripe_refund_id,pago_neto_proveedor,monto_reembolsado,retencion_plataforma,stripe_session_id",
      )
      .eq("trabajo_id", id),
  )

function validarMovimiento(h, e, esperado) {
  assert.equal(e.hito_id, h.id)
  assert.equal(cents(e.monto_base), h.importe_centimos)
  assert.equal(cents(e.comision_cliente), h.comision_cliente_centimos)
  assert.equal(cents(e.comision_proveedor_original), h.comision_proveedor_centimos)
  assert.equal(e.liquidacion_estado, "completada")
  const importe = cents(e.monto),
    transferido = cents(e.pago_neto_proveedor),
    reembolsado = cents(e.monto_reembolsado),
    plataforma = cents(e.retencion_plataforma)
  assert.equal(importe, Number(h.importe_centimos) + Number(h.comision_cliente_centimos))
  assert.equal(importe, transferido + reembolsado + plataforma)
  assert.equal(Boolean(e.stripe_transfer_id), transferido > 0)
  assert.equal(Boolean(e.stripe_refund_id), reembolsado > 0)
  const base = h.importe_centimos
  const dev = esperado === "parcial" ? Math.floor(base / 2) : ["cliente", "cancelacion"].includes(esperado) ? base : 0
  assert.equal(reembolsado, dev)
  const comision = Math.floor((2 * h.comision_proveedor_centimos * (base - dev) + base) / (2 * base))
  assert.equal(transferido, base - dev - comision)
  assert.equal(e.estado, dev === base ? "reembolsado" : "completado")
  assert.equal(h.estado, dev === base ? "cancelado" : "completado")
  return { estado: h.estado, escrow: e.estado, importe, transferido, reembolsado, plataforma }
}

export async function cerrarHitos({ c, p, n, trabajo: t }, admin) {
  const { id } = t,
    variante = tipo(n),
    r = { hitos: [] }
  const ruta = "/trabajos/" + id + "/hitos"
  const call = async (actor, name, args, path = ruta) => {
    const x = await act(actor, name, args, path)
    if (!x || x.error) throw new Error(x?.error || "Sin respuesta de " + name)
    return x.data ?? x
  }
  const plan = await fases(id)
  assert.equal(plan.length, 2)
  assert.equal(
    plan.reduce((s, h) => s + Number(h.importe_centimos), 0),
    cents(t.precio_acordado),
  )
  for (let i = 0; i < plan.length; i++) {
    const h = plan[i],
      modo = i === 0 ? "normal" : variante,
      args = [id, h.id]
    const hr = (r.hitos[i] = {})
    const path = "/pago/" + id + "?hito=" + h.id
    const hEstado = async () => (await one("trabajos_hitos", h.id, "estado")).estado
    const escrow = async () => (await pagos(id)).find((e) => e.hito_id === h.id)
    const verificarRetenido = async () => {
      const x = await escrow()
      assert.equal(x.estado, "fondos_retenidos")
      assert.equal(x.stripe_transfer_id, null)
      assert.equal(x.stripe_refund_id, null)
    }
    assert.equal(h.estado, "pendiente")
    const reserva = await call(c, "pagarHito", args, path)
    assert.ok(reserva.escrow?.stripe_session_id, "Sin sesión de pago")
    assert.equal(cents(reserva.desglose.precioBase), h.importe_centimos)
    assert.equal(cents(reserva.desglose.comisionCliente), h.comision_cliente_centimos)
    await conciliar(reserva.escrow.stripe_session_id)
    assert.equal((await escrow()).id, reserva.escrow.id)
    assert.equal(await hEstado(), "financiado")
    assert.equal((await empleo(id)).estado, "en_progreso")
    await verificarRetenido()

    if (i === 0 && variante === "reintento" && (await hEstado()) === "financiado") {
      const pronto = await act(c, "pagarHito", [id, plan[1].id], "/pago/" + id + "?hito=" + plan[1].id)
      assert.match(pronto.error || "", /hito anterior/i)
      const aprobacion = await act(c, "aprobarHito", args, ruta)
      assert.match(aprobacion.error || "", /no admite liberar fondos/i)
      await verificarRetenido()
    }
    let estado = await hEstado()
    if (!["cancelado", "completado"].includes(estado)) {
      if (modo === "cancelacion") {
        if ((await empleo(id)).cancelacion_estado !== "pendiente") {
          await call(
            c,
            "solicitarCancelacion",
            [id, "No podremos acceder para realizar la segunda fase."],
            "/mis-ofertas",
          )
        }
        const rev = (await empleo(id)).cancelacion_revision
        await call(p, "responderCancelacion", [id, true, "", [], rev], "/mis-ofertas")
      } else {
        if (estado === "financiado") {
          if ((n === 441 || n === 460) && i === 1) {
            const medido = await act(p, "entregarHito", [...args, { mensaje: limite, archivos: [] }], ruta)

            assert.match(medido.error, /4\.000 caracteres/)
            assert.equal(await hEstado(), "financiado")
            await verificarRetenido()
          }
          await call(p, "entregarHito", [
            ...args,
            {
              mensaje:
                n === 460 && i === 1
                  ? valido
                  : i === 0
                    ? "Medidas verificadas y material disponible."
                    : "Trabajo terminado y zona recogida.",
              archivos: [],
            },
          ])
          if (n === 460 && i === 1) {
            assert.equal((await one("trabajos_hitos", h.id, "mensaje_entrega")).mensaje_entrega, valido)
          }
          assert.equal(await hEstado(), "entregado")
          await verificarRetenido()
        }
        if (modo === "cambios" && (await hEstado()) === "entregado") {
          if (n === 441 || n === 460) {
            const medido = await act(c, "solicitarCambiosHito", [...args, limite, []], ruta)

            assert.match(medido.error, /4\.000 caracteres/)
            assert.equal(await hEstado(), "entregado")
            await verificarRetenido()
          }
          await call(c, "solicitarCambiosHito", [
            ...args,
            n === 460 ? valido : "Queda pendiente revisar el último acabado y retirar los restos.",
            [],
          ])
          if (n === 460 && i === 1) {
            assert.equal((await one("trabajos_hitos", h.id, "observaciones_revision")).observaciones_revision, valido)
          }
          assert.equal(await hEstado(), "cambios_solicitados")
          await verificarRetenido()
        }
        if ((await hEstado()) === "cambios_solicitados") {
          await call(p, "entregarHito", [
            ...args,
            { mensaje: "Revisado el acabado final y retirados los restos según lo acordado.", archivos: [] },
          ])
          assert.equal(await hEstado(), "entregado")
          await verificarRetenido()
        }
        if (["parcial", "cliente", "proveedor"].includes(modo)) {
          if ((await hEstado()) !== "en_disputa") {
            const d = await call(c, "crearDisputa", [
              {
                trabajo_id: id,
                hito_id: h.id,
                motivo:
                  "Hay una discrepancia sobre el alcance de la última entrega. Solicitamos mediación sobre este hito.",
              },
            ])
            assert.equal(d.escrow_id, (await escrow()).id)
            hr.disputa = d.id
          }
          assert.equal((await escrow()).estado, "disputa")
          assert.equal((await empleo(id)).estado, "en_disputa")
          assert.equal(await hEstado(), "en_disputa")
          const params = {
            disputa_id: hr.disputa,
            resolucion: modo,
            nota: "Resolución del expediente simulado por alcance y entrega conforme a la revisión de ambas partes.",
          }
          if (modo === "parcial") params.monto_reembolso = Math.floor(h.importe_centimos / 2) / 100
          await call(admin, "resolverDisputa", [params], "/admin/disputas")
          assert.equal((await one("disputas", hr.disputa, "estado")).estado, "resuelta")
        } else if (modo === "reintento") {
          const dos = await Promise.all([act(c, "aprobarHito", args, ruta), act(c, "aprobarHito", args, ruta)])
          assert.ok(
            dos.some((x) => x.success),
            dos.map((x) => x.error).join(" / "),
          )
          const transferencia = (await escrow()).stripe_transfer_id
          await call(c, "aprobarHito", args)
          assert.ok(transferencia)
          assert.equal((await escrow()).stripe_transfer_id, transferencia)
        } else {
          await call(c, "aprobarHito", args)
        }
      }
    }
    const [estadoFases, escrows, contrato] = await Promise.all([fases(id), pagos(id), empleo(id)])
    const pago = escrows.filter((e) => e.hito_id === h.id)
    assert.equal(pago.length, 1)
    Object.assign(hr, validarMovimiento(estadoFases[i], pago[0], modo))
    if (i === 0) {
      if (estadoFases[1].estado === "pendiente") {
        assert.equal(contrato.estado, "en_progreso")
        assert.equal(escrows.length, 1)
      }
    } else {
      assert.equal(escrows.length, 2)
      assert.equal(estadoFases[0].estado, "completado")
      assert.equal(contrato.estado, ["cancelacion", "cliente"].includes(variante) ? "cancelado" : "completado")
      assert.equal(contrato.pago_bloqueado, variante === "cancelacion")
      r.estado = contrato.estado
    }
  }
  for (const [actor, rol] of [
    [c, "cliente"],
    [p, "proveedor"],
  ]) {
    const vista = await leer(actor.supabase.rpc("obtener_plan_hitos", { p_trabajo: id }))
    assert.equal(vista.rol, rol)
    assert.equal(vista.estado, r.estado)
    assert.equal(vista.hitos.length, 2)
    for (const [i, h] of vista.hitos.entries()) {
      assert.equal(h.estado, r.hitos[i].estado)
      assert.equal(h.escrow.estado, r.hitos[i].escrow)
      assert.equal(h.escrow.liquidacion_estado, "completada")
      if (rol === "cliente") assert.equal(cents(h.escrow.monto_reembolsado), r.hitos[i].reembolsado)
      else assert.equal(h.escrow.neto_proveedor_centimos, r.hitos[i].transferido)
    }
  }
  return variante
}
