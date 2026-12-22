import assert from 'node:assert/strict'
import {act,db as evidence,leer as sample} from './local.mjs'
const cash=amount=>{
  assert.ok(amount!=null && Number.isFinite(Number(amount)), 'Falta un importe')
  return Math.round(Number(amount)*100)
}
const route={cliente:'/mis-solicitudes',proveedor:'/mis-trabajos',admin:'/admin/disputas'}
const query=(table,fields,id)=>sample(evidence.from(table).select(fields).eq('trabajo_id',id).maybeSingle())
const getJob=id=>sample(evidence.from('trabajos').select('estado,cliente_id,profesional_id,pago_bloqueado,cancelacion_estado,cancelacion_revision,cancelacion_respuesta_razon,progreso').eq('id',id).single())
const getPayment=id=>query('transacciones_escrow','id,estado,liquidacion_estado,liquidacion_operacion_id,monto,monto_base,comision_cliente,comision_cliente_retenida,comision_proveedor_original,comision_proveedor,pago_neto_proveedor,retencion_plataforma,monto_reembolsado,stripe_transfer_id,stripe_refund_id,stripe_refund_status',id)
const getDispute=id=>query('disputas','id,estado,tipo,resolucion,escrow_id,estado_trabajo_previo,resuelto_por,responsable_id,actor_apertura_id,origen,motivo',id)
const snapshot=id=>Promise.all([getJob(id),getPayment(id),getDispute(id)])
const scenarios = n=> n<=290 ? 'entrega_rechazada' : n<=310 ? 'disputa_cliente' : n<=330 ? 'disputa_profesional' : n<=350 ? 'cancelacion_rechazada' : 'retirada_y_continuacion'

export async function resolverDisputa({c,p,n,trabajo:t},admin){
 const {id}=t
  const escenario=scenarios(n)
  const retirada=n>350
  const resolucion=retirada?'retirada':['cliente','proveedor','parcial'][(n-261)%3]
  const inicia=n<=310?'cliente':n<=330?'proveedor':n%2===1?'cliente':'proveedor'
  const contrario=inicia==='cliente'?'proveedor':'cliente'

 const output={}
 const actors={cliente:c,proveedor:p,admin}
    const invoke=async (who,name,args)=>{
      const result=await act(actors[who],name,args,route[who])
      if(result.error)throw Error(name+' / '+result.error)
      return result.data??result.success
    }
    const deliver=()=>invoke('proveedor','marcarTrabajoEntregado',[id,'He terminado los trabajos acordados y realizado la comprobación final.',[]])
    let [job,pay,d]=await snapshot(id)
    assert.equal(job.cliente_id,c.id)
    assert.equal(job.profesional_id,p.id)
    assert.equal(cash(pay.monto_base),cash(t.precio_acordado))
    output.escrow=pay.id
    output.estado=job.estado
    const base=cash(pay.monto_base)
    const refund=resolucion==='cliente'?base:resolucion==='parcial'?Math.round(base*0.4):0
    if(!d){
      assert.equal(pay.estado,'fondos_retenidos')
      assert.equal(pay.liquidacion_operacion_id,null)
      assert.ok(['en_progreso','entregado'].includes(job.estado))
      if(job.estado==='en_progreso' && !job.progreso && job.cancelacion_estado!=='pendiente'){
        await invoke('proveedor','actualizarProgresoTrabajo',[id,35+n%31,'He completado la primera fase y he comprobado los materiales.'])
        output.avance=true
      }
      if(escenario==='entrega_rechazada'){
        if(job.estado!=='entregado')await deliver()
        assert.equal((await getJob(id)).estado,'entregado')
        output.entrega=true
        await invoke('cliente','rechazarEntrega',[id,'Quedan remates sin terminar y la entrega no coincide con lo acordado.',[]])
      }else if(escenario==='cancelacion_rechazada'){
        if(job.cancelacion_estado!=='pendiente')await invoke(inicia,'solicitarCancelacion',[id,'La fecha acordada ha dejado de ser viable y solicito cancelar el servicio.'])
        job=await getJob(id)
        assert.ok(job.cancelacion_revision)
        await invoke(contrario,'responderCancelacion',[id,false,'El trabajo ya está iniciado. Propongo mantener el contrato y revisar el calendario.',[],job.cancelacion_revision])
      }else{
        await invoke(inicia,'crearDisputa',[{trabajo_id:id,motivo:inicia==='cliente'?'Los plazos y materiales se han desviado de lo previsto. Solicito mediación.':'Hay tareas adicionales que exceden el alcance inicial. Solicito revisar el acuerdo.'}])
      }
      ;[job,pay,d]=await snapshot(id)
    }
    assert.ok(d?.id)
    assert.equal(d.origen,'usuario')
    assert.equal(d.escrow_id,pay.id)
    assert.equal(d.tipo,inicia)
    output.disputa=d.id
    if(escenario==='cancelacion_rechazada'){
      assert.equal(job.cancelacion_estado,'rechazada')
      assert.ok(job.cancelacion_respuesta_razon)
      assert.match(d.motivo,/Oposición:/i)
      output.ambas_versiones=true
    }
    if(['abierta','en_revision'].includes(d.estado)){
      assert.equal(job.estado,'en_disputa')
      assert.equal(job.pago_bloqueado,true)
      if(!pay.liquidacion_operacion_id){
        assert.equal(pay.estado,'disputa')
        assert.ok(!pay.stripe_refund_id && !pay.stripe_transfer_id)
        const locked=await act(actors.cliente,'confirmarTrabajoCompletado',[id],route.cliente)
        assert.match(locked?.error||'',/pago retenido|no admite liberar fondos|disputa/i)
        const after=await getPayment(id)
        assert.ok(after.estado==='disputa' && !after.liquidacion_operacion_id && !after.stripe_transfer_id && !after.stripe_refund_id)
        output.liberacion_bloqueada=true
      }
      if(retirada){
        await invoke(inicia,'retirarDisputa',[d.id])
        ;[job,pay,d]=await snapshot(id)
        assert.equal(d.estado,'retirada')
        assert.equal(job.estado,'en_progreso')
        assert.ok(!job.pago_bloqueado)
        assert.equal(pay.estado,'fondos_retenidos')
        output.restaurado=true
      }else{
        if(d.estado==='abierta')await invoke('admin','asignarmeDisputa',[d.id,true])
        const assigned=await getDispute(id)
        assert.equal(assigned.estado,'en_revision')
        assert.equal(assigned.responsable_id,admin.id)
        output.asignada=true
        const detalle=await invoke('admin','obtenerDetalleDisputa',[d.id])
        assert.equal(detalle.disputa?.id,d.id)
        assert.equal(detalle.trabajo?.id,id)
        assert.equal(detalle.escrow?.id,pay.id)
        assert.equal(detalle.cliente?.id,c.id)
        assert.equal(detalle.profesional?.id,p.id)
        assert.equal(detalle.responsable?.id,admin.id)
        assert.ok(detalle.actualizaciones?.length>0,'Falta historial de avance en la mediación')
        output.historial_revisado=true
        const params={disputa_id:d.id,resolucion,nota:resolucion==='cliente'?'El alcance entregado es insuficiente. Se devuelve el precio base al cliente.':resolucion==='proveedor'?'La revisión acredita la prestación conforme a lo acordado. Procede liquidar al profesional.':'La revisión estima un grado de cumplimiento parcial y reconoce una devolución del cuarenta por ciento.',...(resolucion==='parcial'?{monto_reembolso:refund/100}:{})}
        await invoke('admin','resolverDisputa',[params])
        if(n%10===0){
          await invoke('admin','resolverDisputa',[params])
          output.resolucion_repetida=true
        }
      }
    }
    if(retirada && d.estado==='retirada' && job.estado!=='completado'){
      if(job.estado==='en_progreso')await deliver()
      assert.equal((await getJob(id)).estado,'entregado')
      output.entrega=true
      await invoke('cliente','confirmarTrabajoCompletado',[id])
    }
    ;[job,pay,d]=await snapshot(id)
    output.estado=job.estado
    output.estado_disputa=d.estado
    output.estado_pago=pay.estado
    output.liquidacion=pay.liquidacion_estado
    assert.equal(job.estado,resolucion==='cliente'?'rechazado':'completado')
    assert.equal(d.estado,retirada?'retirada':'resuelta')
    if(!retirada){
      assert.equal(d.resolucion,resolucion)
      assert.equal(d.resuelto_por,admin.id)
    }
    assert.equal(pay.estado,resolucion==='cliente'?'reembolsado':'completado')
    assert.equal(pay.liquidacion_estado,'completada')
    const net=cash(pay.pago_neto_proveedor),fee=cash(pay.retencion_plataforma)
    assert.equal(cash(pay.monto_reembolsado),refund)
    assert.equal(cash(pay.monto),net+fee+refund)
    assert.equal(cash(pay.comision_cliente_retenida),cash(pay.comision_cliente))
    assert.equal(cash(pay.comision_proveedor)+net,base-refund)
    assert.equal(Boolean(pay.stripe_transfer_id),net>0)
    assert.equal(Boolean(pay.stripe_refund_id),refund>0)
    if(refund>0)assert.equal(pay.stripe_refund_status,'succeeded')
    Object.assign(output,{cuadra:true,cobro_centimos:cash(pay.monto),neto_centimos:net,reembolso_centimos:refund,retencion_centimos:fee})
    for(const role of ['cliente','proveedor']){
      const disputes=await invoke(role,'obtenerMisDisputas',[])
      const visible=disputes.find(v=>v.id===d.id)
      assert.equal(visible?.estado,d.estado)
      assert.equal(visible?.trabajo_estado,job.estado)
      assert.equal(visible?.resolucion,d.resolucion)
      assert.equal(visible?.soy_cliente,role==='cliente')
      output['visible_'+role]=true
    }
    assert.ok(output.liberacion_bloqueada)
 return escenario
}
