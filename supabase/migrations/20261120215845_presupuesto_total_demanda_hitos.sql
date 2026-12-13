-- Las demandas ya publicadas conservan sus condiciones hasta que el cliente cambie el reparto.
create or replace function diime_private.validar_fechas_hitos(p_hitos jsonb, p_fecha_final date)
returns void language plpgsql immutable set search_path = '' as $$
declare
  fecha date;
  anterior date;
begin
  for fecha in
    select nullif(h->>'fecha_limite', '')::date from jsonb_array_elements(p_hitos) with ordinality as fases(h, orden)
    where nullif(h->>'fecha_limite', '') is not null order by orden
  loop
    if fecha > p_fecha_final then
      raise exception 'La fecha de un hito no puede superar la fecha final del trabajo.' using errcode = '22023';
    end if;
    if fecha < anterior then
      raise exception 'Las fechas de los hitos deben seguir el orden de las fases.' using errcode = '22023';
    end if;
    anterior := fecha;
  end loop;
end;
$$;
revoke all on function diime_private.validar_fechas_hitos(jsonb,date) from public, anon, authenticated;

create or replace function diime_private.guardar_plan_solicitud()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  repartido bigint;
  menor_importe bigint;
begin
  if new.modalidad_pago = 'hitos' then
    if tg_op = 'INSERT' or (new.modalidad_pago, new.hitos_sugeridos, new.fecha_necesaria)
       is distinct from (old.modalidad_pago, old.hitos_sugeridos, old.fecha_necesaria) then
      perform diime_private.validar_fechas_hitos(new.hitos_sugeridos, new.fecha_necesaria);
    end if;
  end if;
  if tg_op = 'UPDATE' then
    if (new.modalidad_pago, new.hitos_sugeridos, new.presupuesto_max)
       is not distinct from (old.modalidad_pago, old.hitos_sugeridos, old.presupuesto_max) then
      return new;
    end if;
  end if;

  perform diime_private.validar_plan_hitos(new.hitos_sugeridos, null, true);
  if new.modalidad_pago = 'unico' then
    if new.hitos_sugeridos <> '[]'::jsonb then raise exception 'El pago único no tiene hitos'; end if;
    return new;
  end if;

  if new.presupuesto_max is null or new.presupuesto_max not between 1 and 100000 then
    raise exception 'Indica un presupuesto máximo total entre 1 € y 100.000 €, con un máximo de dos decimales.' using errcode = '22023';
  end if;
  if jsonb_array_length(new.hitos_sugeridos) < 2 then
    raise exception 'Añade al menos dos hitos o elige pago único.' using errcode = '22023';
  end if;
  select sum((h->>'importe_centimos')::bigint), min((h->>'importe_centimos')::bigint)
    into repartido, menor_importe from jsonb_array_elements(new.hitos_sugeridos) as h;
  if menor_importe < 50 then
    raise exception 'Cada hito debe tener un importe mínimo de 0,50 €.' using errcode = '22023';
  end if;
  if repartido <> new.presupuesto_max * 100 then
    raise exception 'La suma de los hitos debe coincidir con el presupuesto máximo total.' using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger trg_hitos_solicitud on public.solicitudes;
create trigger trg_hitos_solicitud
before insert or update of modalidad_pago, hitos_sugeridos, presupuesto_max, fecha_necesaria on public.solicitudes
for each row execute function diime_private.guardar_plan_solicitud();

-- Comprobar también al aceptar: el cliente puede adelantar el plazo después de recibir ofertas.
create or replace function diime_private.comprobar_fechas_oferta()
returns trigger language plpgsql security definer set search_path = '' as $$
declare limite date;
begin
  if tg_op = 'INSERT'
     or (new.solicitud_id, new.modalidad_pago, new.plan_hitos, new.plan_version)
        is distinct from (old.solicitud_id, old.modalidad_pago, old.plan_hitos, old.plan_version)
     or (new.plan_estado = 'acordado' and old.plan_estado is distinct from new.plan_estado)
     or (new.estado = 'aceptada' and old.estado is distinct from new.estado) then
    select s.fecha_necesaria into limite from public.solicitudes s where s.id = new.solicitud_id for share;
    perform diime_private.validar_fechas_hitos(new.plan_hitos, limite);
  end if;
  return new;
end;
$$;
revoke all on function diime_private.comprobar_fechas_oferta() from public, anon, authenticated;
create trigger trg_hitos_oferta_fechas
before insert or update of solicitud_id, modalidad_pago, plan_hitos, plan_version, plan_estado, estado on public.ofertas
for each row when (new.modalidad_pago = 'hitos') execute function diime_private.comprobar_fechas_oferta();

-- Cada contrato y cada revisión aceptada o propuesta pasan por la tabla de versiones.
create or replace function diime_private.comprobar_fechas_version_trabajo()
returns trigger language plpgsql security definer set search_path = '' as $$
declare limite date;
begin
  select s.fecha_necesaria into limite from public.trabajos t join public.solicitudes s on s.id = t.solicitud_id
    where t.id = new.trabajo_id for share of s;
  perform diime_private.validar_fechas_hitos(new.plan_hitos, limite);
  return new;
end;
$$;
revoke all on function diime_private.comprobar_fechas_version_trabajo() from public, anon, authenticated;
create trigger trg_hitos_fechas_version_trabajo
before insert or update of plan_hitos, estado on public.trabajos_planes_hitos
for each row when (new.estado in ('pendiente', 'aceptado')) execute function diime_private.comprobar_fechas_version_trabajo();

-- Añadir el límite a las proyecciones que ya verifican parte, permisos y visibilidad de comisiones.
do $proyeccion$
declare
  f regprocedure;
  original text;
  alias_tabla text;
  clave text;
begin
  foreach f in array array['diime_private.obtener_plan_oferta(uuid)'::regprocedure, 'diime_private.obtener_plan_hitos(uuid)'::regprocedure] loop
    alias_tabla := case when f = 'diime_private.obtener_plan_oferta(uuid)'::regprocedure then 'o' else 't' end;
    clave := '''precio_centimos'',round(' || alias_tabla || '.';
    original := pg_get_functiondef(f);
    if position(clave in original) = 0 then raise exception 'No se encuentra la proyección del plan en %', f; end if;
    execute replace(original, clave, '''fecha_final'',(select s.fecha_necesaria from public.solicitudes s where s.id='
                    || alias_tabla || '.solicitud_id),' || clave);
  end loop;
end;
$proyeccion$;
