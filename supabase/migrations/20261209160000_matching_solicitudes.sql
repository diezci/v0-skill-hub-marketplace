begin;

-- A committed request and its job always become visible together. Historical
-- requests have already sent their original notifications and are not replayed.
create table diime_private.matching_procesos (
  solicitud_id uuid primary key references public.solicitudes on delete cascade,
  internos_listos boolean not null default false,
  externos_listos boolean not null default false,
  estado text not null default 'pendiente' check (estado in ('pendiente','terminado','revision')),
  disponible timestamptz not null default now(),
  intentos integer not null default 0,
  turno uuid
);
create index matching_cola on diime_private.matching_procesos(disponible) where estado='pendiente';

-- An unsubscribe link remains valid even when its original request is deleted.
create table diime_private.matching_contactos (
  email text primary key,
  token_baja uuid not null unique default gen_random_uuid(),
  baja boolean not null default false,
  ultimo_contacto timestamptz
);
create table diime_private.matching_destinos (
  id uuid primary key default gen_random_uuid(),
  solicitud_id uuid not null references diime_private.matching_procesos on delete cascade,
  usuario_id uuid,
  empresa_id uuid,
  email text references diime_private.matching_contactos,
  fuente_url text,
  evidencia text,
  categoria text not null,
  ubicacion text,
  titulo text not null,
  mensaje text not null,
  link text not null,
  primer_intento timestamptz,
  estado text not null default 'pendiente' check (estado in ('pendiente','enviado','omitido','revision')),
  check ((usuario_id is null) <> (email is null)),
  unique(solicitud_id, usuario_id),
  unique(solicitud_id, empresa_id),
  unique(solicitud_id, email)
);
create unique index matching_empresa_externa_unica
  on diime_private.matching_destinos(solicitud_id,split_part(email,'@',2)) where email is not null;
revoke all on diime_private.matching_procesos, diime_private.matching_contactos,
  diime_private.matching_destinos from public, anon, authenticated, service_role;

create function diime_private.encolar_matching() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.estado='abierta' then
    insert into diime_private.matching_procesos(solicitud_id) values (new.id) on conflict do nothing;
  end if;
  return new;
end $$;
revoke all on function diime_private.encolar_matching() from public, anon, authenticated, service_role;
create trigger matching_solicitud_publicada after insert on public.solicitudes
for each row execute function diime_private.encolar_matching();

-- If the request changes while the model is working, invalidate that lease.
-- Already delivered notifications still occupy their slot. Never resend an
-- ambiguous email for an older version of the service request.
create function diime_private.actualizar_matching() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if row(new.titulo,new.descripcion,new.categoria_id,new.ubicacion,new.presupuesto_min,new.presupuesto_max)
    is not distinct from row(old.titulo,old.descripcion,old.categoria_id,old.ubicacion,old.presupuesto_min,old.presupuesto_max)
    then return new; end if;
  update diime_private.matching_procesos set turno=null, disponible=now(), internos_listos=false, externos_listos=false
    where solicitud_id=new.id and estado='pendiente';
  if found then
    delete from diime_private.matching_destinos where solicitud_id=new.id and email is not null
      and estado='pendiente' and primer_intento is null;
    update diime_private.matching_destinos set estado=case when primer_intento is null then 'omitido' else 'revision' end
      where solicitud_id=new.id and estado='pendiente';
  end if;
  return new;
end $$;
revoke all on function diime_private.actualizar_matching() from public,anon,authenticated,service_role;
create trigger matching_solicitud_editada after update of titulo,descripcion,categoria_id,ubicacion,presupuesto_min,presupuesto_max on public.solicitudes
for each row execute function diime_private.actualizar_matching();

create function diime_private.matching_solicitud_activa(p_solicitud uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.solicitudes s join public.profiles p on p.id=s.cliente_id
    where s.id=p_solicitud and s.estado='abierta' and s.categoria_id is not null and p.cuenta_eliminada is null
      and not exists(select 1 from public.cuenta_restricciones r where r.suspendida and r.usuario_id in (s.cliente_id,s.actor_usuario_id))
  )
$$;
revoke all on function diime_private.matching_solicitud_activa(uuid) from public,anon,authenticated,service_role;

create function public.matching_tomar(p_solicitud uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare j diime_private.matching_procesos; s public.solicitudes; categoria text;
begin
  select * into j from diime_private.matching_procesos
    where estado='pendiente' and disponible<=now() and (p_solicitud is null or solicitud_id=p_solicitud)
    order by disponible, solicitud_id limit 1 for update skip locked;
  if not found then return null; end if;
  select * into s from public.solicitudes where id=j.solicitud_id;
  if not diime_private.matching_solicitud_activa(s.id) then
    update diime_private.matching_procesos set estado='terminado',turno=null where solicitud_id=j.solicitud_id;
    return jsonb_build_object('omitido',true);
  end if;
  select nombre into categoria from public.categorias where id=s.categoria_id;
  update diime_private.matching_procesos set turno=gen_random_uuid(), disponible=now()+interval '4 minutes', intentos=intentos+1
    where solicitud_id=j.solicitud_id returning * into j;
  return jsonb_build_object('id',s.id,'turno',j.turno,'categoria',categoria,'ubicacion',s.ubicacion,'requisitos',left(s.titulo||' '||s.descripcion,1800),
    'internosListos',j.internos_listos,'externosListos',j.externos_listos);
end $$;

create function diime_private.matching_bloquear(p_solicitud uuid,p_turno uuid) returns boolean
language sql security definer set search_path='' as $$
  select true from diime_private.matching_procesos j join public.solicitudes s on s.id=j.solicitud_id
    where j.solicitud_id=p_solicitud and j.estado='pendiente' and j.turno=p_turno and j.disponible>now()
      and diime_private.matching_solicitud_activa(s.id) for update of j for share of s;
$$;

create function diime_private.matching_ya_registrado(p_email text,p_host text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from auth.users where lower(email)=p_email)
    or exists(select 1 from public.profiles where lower(email)=p_email)
    or exists(select 1 from public.empresas e where lower(e.email_contacto)=p_email or lower(e.email)=p_email
      or regexp_replace(split_part(regexp_replace(lower(e.sitio_web),'^https?://',''), '/', 1),'^www\.','')=p_host)
$$;

-- Freeze each stage once, under the same lock as its slots and in-app notices.
create function public.matching_preparar(p_solicitud uuid,p_turno uuid,p_fase text,p_candidatos jsonb) returns integer
language plpgsql security definer set search_path='' as $$
declare
  j diime_private.matching_procesos; s public.solicitudes; cat text; c record; item jsonb;
  cantidad integer; direccion text; dominio text; contacto diime_private.matching_contactos;
  asunto text; texto text; enlace text;
begin
  if not coalesce(diime_private.matching_bloquear(p_solicitud,p_turno),false) then raise exception 'Turno de matching no vigente'; end if;
  select * into j from diime_private.matching_procesos where solicitud_id=p_solicitud;
  select * into s from public.solicitudes where id=p_solicitud;
  select nombre into strict cat from public.categorias where id=s.categoria_id;
  select count(*) into cantidad from diime_private.matching_destinos where solicitud_id=p_solicitud;
  asunto := 'Nueva demanda en tu área';
  texto := format('Se ha publicado "%s" (%s). Échale un vistazo y envía tu oferta.',s.titulo,cat);
  enlace := '/demandas?solicitud='||s.id||'&aspecto=demanda_nueva';
  if p_fase='internos' and not j.internos_listos then
    for c in select v.usuario_id,v.empresa_id from jsonb_array_elements(p_candidatos) with ordinality a(item,puesto)
      join public.matching_candidatos_demanda(p_solicitud) v on v.usuario_id=(a.item->>'usuarioId')::uuid
        and v.empresa_id is not distinct from (a.item->>'empresaId')::uuid
      order by a.puesto
    loop
      exit when cantidad>=3;
      insert into diime_private.matching_destinos(solicitud_id,usuario_id,empresa_id,categoria,ubicacion,titulo,mensaje,link)
        values(s.id,c.usuario_id,c.empresa_id,cat,s.ubicacion,asunto,texto,enlace) on conflict do nothing;
      if found then
        insert into public.notificaciones(usuario_id,tipo,metadata,titulo,mensaje,link,leida)
          values(c.usuario_id,'demanda_nueva',jsonb_build_object('solicitud_id',s.id,'titulo_trabajo',s.titulo),asunto,texto,enlace,false);
        cantidad:=cantidad+1;
      end if;
    end loop;
    update diime_private.matching_procesos set internos_listos=true,externos_listos=(cantidad>=3) where solicitud_id=p_solicitud;
  elsif p_fase='externos' and j.internos_listos and not j.externos_listos then
    for item in select value from jsonb_array_elements(p_candidatos) loop
      exit when cantidad>=3;
      direccion:=lower(trim(item->>'email')); dominio:=split_part(direccion,'@',2);
      if direccion is null or direccion !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
        or coalesce(item->>'fuenteUrl','') not like 'https://%' or nullif(item->>'evidencia','') is null
        or diime_private.matching_ya_registrado(direccion,dominio) then continue; end if;
      insert into diime_private.matching_contactos(email) values(direccion) on conflict do nothing;
      select * into contacto from diime_private.matching_contactos where email=direccion for update;
      if contacto.baja or contacto.ultimo_contacto>now()-interval '30 days' or exists(
        select 1 from diime_private.matching_destinos reservado
        where reservado.email=direccion and reservado.estado='pendiente' and reservado.solicitud_id<>s.id
          and diime_private.matching_solicitud_activa(reservado.solicitud_id)
      ) then continue; end if;
      insert into diime_private.matching_destinos(solicitud_id,email,fuente_url,evidencia,categoria,ubicacion,titulo,mensaje,link)
        values(s.id,direccion,item->>'fuenteUrl',left(item->>'evidencia',6000),cat,s.ubicacion,asunto,texto,enlace)
        on conflict do nothing;
      if found then
        cantidad:=cantidad+1;
      end if;
    end loop;
    update diime_private.matching_procesos set externos_listos=true where solicitud_id=p_solicitud;
  elsif p_fase not in ('internos','externos') or (p_fase='externos' and not j.internos_listos) then
    raise exception 'Fase de matching inválida';
  end if;
  return cantidad;
end $$;

create function public.matching_siguiente_envio(p_solicitud uuid,p_turno uuid,p_excluir uuid[] default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare d diime_private.matching_destinos; contacto diime_private.matching_contactos;
begin
  if not coalesce(diime_private.matching_bloquear(p_solicitud,p_turno),false) then return null; end if;
  for d in select * from diime_private.matching_destinos where solicitud_id=p_solicitud and estado='pendiente' and not (id=any(p_excluir))
    order by usuario_id nulls last,id for update
  loop
    if d.email is not null then
      select * into contacto from diime_private.matching_contactos where email=d.email for update;
      if contacto.baja or (d.primer_intento is null and contacto.ultimo_contacto>now()-interval '30 days')
        or diime_private.matching_ya_registrado(d.email,split_part(d.email,'@',2)) then
        update diime_private.matching_destinos set estado='omitido' where id=d.id;
        continue;
      end if;
    elsif not exists(select 1 from public.matching_candidatos_demanda(p_solicitud) c where
      c.usuario_id=d.usuario_id and c.empresa_id is not distinct from d.empresa_id) then
      update diime_private.matching_destinos set estado='omitido' where id=d.id;
      continue;
    end if;
    -- Resend honours idempotency keys for 24 hours. An ambiguous delivery
    -- outside that window needs reconciliation, not another automatic email.
    if d.primer_intento<now()-interval '23 hours' then
      update diime_private.matching_destinos set estado='revision' where id=d.id;
      continue;
    end if;
    if d.email is not null and d.primer_intento is null then
      update diime_private.matching_contactos set ultimo_contacto=now() where email=d.email;
    end if;
    update diime_private.matching_destinos set primer_intento=coalesce(primer_intento,now()) where id=d.id;
    return jsonb_build_object('id',d.id,'email',d.email,'usuarioId',d.usuario_id,'tokenBaja',contacto.token_baja,
      'categoria',d.categoria,'ubicacion',d.ubicacion,'titulo',d.titulo,'mensaje',d.mensaje,'link',d.link);
  end loop;
  return null;
end $$;

create function public.matching_confirmar_envio(p_solicitud uuid,p_turno uuid,p_destino uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not coalesce(diime_private.matching_bloquear(p_solicitud,p_turno),false) then raise exception 'Turno de matching no vigente'; end if;
  update diime_private.matching_destinos set estado='enviado' where solicitud_id=p_solicitud and id=p_destino and estado='pendiente';
end $$;

create function public.matching_cerrar(p_solicitud uuid,p_turno uuid,p_error boolean) returns void
language plpgsql security definer set search_path='' as $$
begin
  update diime_private.matching_procesos j set turno=null,
    estado=case when p_error then 'pendiente' when exists(select 1 from diime_private.matching_destinos d
      where d.solicitud_id=j.solicitud_id and d.estado='revision') then 'revision' else 'terminado' end,
    disponible=now() + interval '1 minute' * least(120,5*intentos)
    where j.solicitud_id=p_solicitud and j.turno=p_turno and
      (p_error or (j.internos_listos and j.externos_listos and not exists(select 1 from diime_private.matching_destinos d
        where d.solicitud_id=j.solicitud_id and d.estado='pendiente')));
end $$;

create function public.baja_invitaciones_matching(p_token uuid) returns void
language sql security definer set search_path='' as $$
  update diime_private.matching_contactos set baja=true where token_baja=p_token
$$;
revoke all on function diime_private.matching_bloquear(uuid,uuid),diime_private.matching_ya_registrado(text,text)
 from public, anon, authenticated, service_role;
revoke all on function public.matching_tomar(uuid),public.matching_preparar(uuid,uuid,text,jsonb),
 public.matching_siguiente_envio(uuid,uuid,uuid[]),public.matching_confirmar_envio(uuid,uuid,uuid),
 public.matching_cerrar(uuid,uuid,boolean),public.baja_invitaciones_matching(uuid) from public,anon,authenticated;
grant execute on function public.matching_tomar(uuid),public.matching_preparar(uuid,uuid,text,jsonb),
 public.matching_siguiente_envio(uuid,uuid,uuid[]),public.matching_confirmar_envio(uuid,uuid,uuid),
 public.matching_cerrar(uuid,uuid,boolean),public.baja_invitaciones_matching(uuid) to service_role;
commit;
