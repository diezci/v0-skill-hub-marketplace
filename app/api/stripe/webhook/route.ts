import type Stripe from "stripe"
import { stripe } from "@/lib/stripe"
import { createClient } from "@supabase/supabase-js"
import { NextResponse } from "next/server"
import { conciliarSesionPagada, liquidarPagoReclamado, validarIdentidadPagoHito } from "@/lib/flujo-pagos"
import { registrarEventoOperativo } from "@/lib/operaciones"
import { errorIdentidadCuentaStripeProveedor, errorIdentidadCuentaStripeEmpresa } from "@/lib/stripe-connect-identidad"
import { actualizarContracargoStripe } from "@/lib/stripe-contracargos"

function getAdminClient() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

const esPagoDiime = (metadata: Stripe.Metadata | null) =>
  metadata?.type === "diime_pago_protegido" || metadata?.type === "escrow"

async function procesarPagoPagado(session: Stripe.Checkout.Session) {
  if (session.payment_status !== "paid" || !esPagoDiime(session.metadata)) return
  await conciliarSesionPagada(getAdminClient(), session)
}

async function registrarEvento(event: Stripe.Event) {
  const supabase = getAdminClient()
  const ahora = new Date().toISOString()
  const { data: nuevo, error: insertError } = await supabase
    .from("stripe_eventos_webhook")
    .insert({ id: event.id, tipo: event.type, ultimo_intento_at: ahora })
    .select("id")
    .maybeSingle()
  if (nuevo) return true
  if (insertError?.code !== "23505") throw insertError

  const { data: existente, error: readError } = await supabase
    .from("stripe_eventos_webhook")
    .select("estado, intentos, ultimo_intento_at")
    .eq("id", event.id)
    .maybeSingle()
  if (readError || !existente) throw readError || new Error("No se pudo recuperar el evento duplicado.")
  if (existente.estado === "completado") return false

  // Un segundo envío simultáneo no debe ejecutar el mismo evento dos veces.
  // Si el proceso anterior murió, se permite reclamarlo de nuevo tras cinco
  // minutos; un evento marcado como error puede reintentarse inmediatamente.
  const intentoAnterior = existente.ultimo_intento_at ? new Date(existente.ultimo_intento_at).getTime() : 0
  const atascado = Date.now() - intentoAnterior > 5 * 60 * 1000
  if (existente.estado === "procesando" && !atascado) return false

  let claim = supabase
    .from("stripe_eventos_webhook")
    .update({
      estado: "procesando",
      intentos: (existente.intentos || 1) + 1,
      ultimo_error: null,
      ultimo_intento_at: ahora,
    })
    .eq("id", event.id)
  claim = existente.estado === "error"
    ? claim.eq("estado", "error")
    : claim.eq("ultimo_intento_at", existente.ultimo_intento_at)
  const { data: reclamado, error: claimError } = await claim.select("id").maybeSingle()
  if (claimError) throw claimError
  return Boolean(reclamado)
}

async function terminarEvento(event: Stripe.Event, error?: unknown) {
  const supabase = getAdminClient()
  const mensajeError = error && typeof error === "object" && "message" in error && typeof error.message === "string"
    ? error.message.trim().slice(0, 2000) || "Error no identificado"
    : "Error no identificado"
  await supabase
    .from("stripe_eventos_webhook")
    .update(
      error
        ? { estado: "error", ultimo_error: mensajeError }
        : { estado: "completado", ultimo_error: null, procesado_at: new Date().toISOString() },
    )
    .eq("id", event.id)
}

export async function POST(request: Request) {
  const body = await request.text()
  const signature = request.headers.get("stripe-signature")
  if (!signature) return NextResponse.json({ error: "No signature" }, { status: 400 })

  const webhookSecret = process.env.DIIME_STRIPE_WEBHOOK_SECRET || process.env.STRIPE_WEBHOOK_SECRET
  if (!webhookSecret) {
    console.error("No hay secreto de firma configurado para el webhook de Stripe.")
    await registrarEventoOperativo({
      area: "stripe",
      severidad: "critica",
      codigo: "webhook_sin_secreto",
      mensaje: "El webhook de Stripe no tiene secreto de firma configurado.",
    })
    return NextResponse.json({ error: "Webhook not configured" }, { status: 503 })
  }

  let event: Stripe.Event
  try {
    event = stripe.webhooks.constructEvent(body, signature, webhookSecret)
  } catch {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 })
  }

  if (process.env.DIIME_PRIVATE_QA && process.env.DIIME_PRIVATE_QA !== "off" && event.livemode !== false) {
    return NextResponse.json({ error: "Test event required" }, { status: 400 })
  }

  try {
    if (!(await registrarEvento(event))) return NextResponse.json({ received: true, duplicate: true })
    const supabase = getAdminClient()

    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        await procesarPagoPagado(event.data.object)
        break

      case "checkout.session.expired":
      case "checkout.session.async_payment_failed": {
        const session = event.data.object
        if (!esPagoDiime(session.metadata)) break
        let query = supabase.from("transacciones_escrow").select("id,stripe_session_id,trabajo_id,hito_id")
        query = session.metadata?.escrow_id
          ? query.eq("id", session.metadata.escrow_id)
          : query.eq("stripe_session_id", session.id)
        const { data: intento, error: readError } = await query.maybeSingle()
        if (readError) throw readError
        if (intento) {
          if (intento.hito_id || session.metadata?.hito_id || session.metadata?.contrato_id) {
            validarIdentidadPagoHito(session.metadata, intento)
          }
          const { error: cierreError } = await supabase.rpc("diime_cerrar_intento", {
            p_escrow: intento.id, p_session: session.id,
          })
          if (cierreError) throw cierreError
        }
        break
      }

      case "account.updated": {
        const account = await stripe.accounts.retrieve(event.data.object.id)
        // Retrieve authoritative Stripe state, then resolve the persisted economic
        // owner. Metadata alone can never redirect a webhook to another owner.
        const { data: empresaCuenta, error: empresaError } = await supabase.from("empresa_cuentas_stripe")
          .select("empresa_id").eq("stripe_account_id", account.id).maybeSingle()
        if (empresaError) throw empresaError
        const { data: profesional, error: profesionalError } = await supabase.from("profesionales")
          .select("id").eq("stripe_account_id", account.id).maybeSingle()
        if (profesionalError) throw profesionalError
        if (empresaCuenta && profesional) throw new Error("Una cuenta Stripe no puede pertenecer a empresa y profesional a la vez.")
        if (empresaCuenta || profesional) {
          const identidad = profesional ? await supabase.rpc("identidad_proveedor_cobros", { p_profesional_id: profesional.id }) : null
          if (identidad?.error || (profesional && (!identidad?.data || !["particular", "empresa"].includes(identidad.data.tipo_proveedor)))) {
            throw new Error("No se pudo comprobar la identidad del proveedor para actualizar sus cobros.")
          }
          const identidadError = empresaCuenta
            ? errorIdentidadCuentaStripeEmpresa(account, empresaCuenta.empresa_id)
            : errorIdentidadCuentaStripeProveedor(account, { id: profesional!.id, tipoProveedor: identidad!.data.tipo_proveedor })
          const { error: actualizarError } = await supabase.rpc(empresaCuenta ? "actualizar_estado_cuenta_stripe_empresa" : "actualizar_estado_cuenta_stripe", {
            ...(empresaCuenta ? { p_empresa_id: empresaCuenta.empresa_id } : { p_profesional_id: profesional!.id, p_empresa_esperada: null }),
            p_account_id: account.id,
            p_onboarding: !identidadError && account.details_submitted,
            p_transferencias: !identidadError && account.capabilities?.transfers === "active",
            p_payouts: !identidadError && account.payouts_enabled,
            p_requisitos: account.requirements?.currently_due || [],
          })
          if (actualizarError) throw actualizarError
        }
        break
      }

      case "refund.failed":
      case "refund.updated": {
        // Delivery can be delayed or unordered. Re-read Stripe's current state
        // and match the durable operation before changing our ledger.
        const refund = await stripe.refunds.retrieve(event.data.object.id)
        const escrowId = refund.metadata?.escrow_id
        if (!escrowId) break
        const { data: escrow, error: readError } = await supabase.from("transacciones_escrow")
          .select("*").eq("id", escrowId).single()
        if (readError) throw readError
        if (escrow.hito_id || refund.metadata?.hito_id || refund.metadata?.contrato_id) {
          validarIdentidadPagoHito(refund.metadata, escrow)
        }
        const paymentIntentId = typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id
        if (!escrow.liquidacion_operacion_id ||
          refund.metadata?.liquidacion_operacion_id !== escrow.liquidacion_operacion_id ||
          paymentIntentId !== escrow.stripe_payment_intent_id ||
          refund.amount !== Math.round(Number(escrow.monto_reembolsado) * 100)) {
          throw new Error("El reembolso de Stripe no coincide con la operación guardada.")
        }
        const sustitutoAutorizado = refund.metadata?.reintento_de === escrow.stripe_refund_id &&
          refund.metadata?.reintento_de === escrow.stripe_refund_reintento_de
        if (escrow.stripe_refund_id && escrow.stripe_refund_id !== refund.id && !sustitutoAutorizado) {
          // A delayed event from a terminal predecessor cannot replace the new
          // attempt. Active mismatches still require explicit reconciliation.
          if (refund.status === "failed" || refund.status === "canceled") break
          throw new Error("El reembolso de Stripe no coincide con el intento autorizado.")
        }
        // A terminal failure can arrive after Stripe initially accepted this
        // Refund. The locked RPC reopens only the financial settlement, keeps
        // its frozen decision and ignores events for replaced attempts.
        const { data: actualizado, error: actualizarError } = await supabase.rpc("diime_registrar_estado_reembolso", {
          p_escrow: escrow.id, p_operacion: escrow.liquidacion_operacion_id,
          p_refund: refund.id, p_estado: refund.status,
          p_error: `El reembolso ${refund.id} terminó como ${refund.status}${refund.failure_reason ? ` (${refund.failure_reason})` : ""}.`,
          p_reintento_de: refund.metadata?.reintento_de || null,
        })
        if (actualizarError) throw actualizarError
        if (refund.status === "succeeded" && actualizado.liquidacion_contexto &&
          actualizado.liquidacion_estado !== "completada" && !actualizado.stripe_disputa_id) {
          await liquidarPagoReclamado(supabase, actualizado)
        }
        break
      }

      case "charge.dispute.created":
      case "charge.dispute.updated":
      case "charge.dispute.closed": {
        const { disputa } = await actualizarContracargoStripe(supabase, event.data.object.id, event)
        const { data: admins } = await supabase.from("profiles").select("id").eq("es_admin", true)
        if (admins?.length) {
          await supabase.from("notificaciones").insert(
            admins.map((a) => ({
              usuario_id: a.id,
              tipo: "disputa_abierta_admin",
              titulo: "Contracargo bancario en Stripe",
              mensaje: `El contracargo del trabajo ${disputa.trabajo_id} figura como ${disputa.stripe_disputa_estado}. Revisa su plazo y concilia su resultado en Diime.`,
              link: "/admin/disputas",
              leida: false,
            })),
          )
        }
        break
      }
    }

    await terminarEvento(event)
    return NextResponse.json({ received: true })
  } catch (error) {
    await terminarEvento(event, error)
    await registrarEventoOperativo({
      area: "stripe",
      severidad: "critica",
      codigo: "webhook_procesamiento_fallido",
      clave: event.type,
      mensaje: "Falló el procesamiento de un evento de Stripe.",
      contexto: { tipo: event.type, evento: event.id },
    })
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 })
  }
}
