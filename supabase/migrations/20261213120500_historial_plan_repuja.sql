-- Al volver a ofertar, guardar_integridad_plan_oferta incrementa plan_version
-- en un BEFORE UPDATE. El UPDATE de la app solo incluye estado y los términos,
-- así que no dispara el AFTER UPDATE OF plan_version del historial.
create trigger trg_hitos_oferta_repuja
  after update of estado on public.ofertas
  for each row
  when (old.estado in ('retirada', 'rechazada') and new.estado = 'pendiente'
        and new.plan_version is distinct from old.plan_version)
  execute function diime_private.historial_plan_oferta();
