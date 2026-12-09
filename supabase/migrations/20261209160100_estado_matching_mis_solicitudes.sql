begin;

create function public.estado_matching_mis_solicitudes(p_solicitudes uuid[])
returns table (solicitud_id uuid, estado text, avisados integer)
language sql stable security definer set search_path = '' as $$
  select s.id, j.estado,
    -- Internal destinations and their in-app notices are inserted atomically.
    -- External destinations only count after the email provider acknowledges them.
    count(d.id) filter (where d.usuario_id is not null or d.estado = 'enviado')::integer
  from public.solicitudes s
  join public.profiles titular on titular.id = s.cliente_id and titular.cuenta_eliminada is null
  join diime_private.matching_procesos j on j.solicitud_id = s.id
  left join diime_private.matching_destinos d on d.solicitud_id = j.solicitud_id
  where s.cliente_id = (select auth.uid()) and s.id = any(p_solicitudes) and s.estado = 'abierta'
  group by s.id, j.estado;
$$;
revoke all on function public.estado_matching_mis_solicitudes(uuid[]) from public, anon, service_role;
grant execute on function public.estado_matching_mis_solicitudes(uuid[]) to authenticated;

commit;
