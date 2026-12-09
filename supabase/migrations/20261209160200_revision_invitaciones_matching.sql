begin;

alter table diime_private.matching_destinos
  add column nombre text, add column asunto text, add column cuerpo text,
  add column version uuid not null default gen_random_uuid(),
  add column envio_token uuid, add column reserva_hasta timestamptz,
  add column aprobado_por uuid, add column proveedor_envio_id text,
  drop constraint matching_destinos_estado_check,
  add check (estado in ('pendiente','borrador','enviando','enviado','omitido','revision'));
alter table diime_private.matching_procesos add column solo_manual boolean not null default false;
create unique index matching_recibo_envio_unico on diime_private.matching_destinos(proveedor_envio_id)
  where proveedor_envio_id is not null;

-- Never replay a delivery whose provider result is unknown. A pre-release
-- worker may still be in flight; its lease can only confirm internal notices.
update diime_private.matching_destinos
set estado=case when primer_intento is null then 'borrador' else 'revision' end
where email is not null and estado='pendiente';
alter table diime_private.matching_destinos add constraint matching_destino_canal_estado
  check ((email is null and estado not in ('borrador','enviando')) or (email is not null and estado<>'pendiente'));

create index matching_avisos_por_solicitud on public.notificaciones ((metadata->>'solicitud_id'))
  where tipo='demanda_nueva';
create index matching_avisos_por_link on public.notificaciones (link) where tipo='demanda_nueva';
create index matching_avisos_por_enlace on public.notificaciones (enlace) where tipo='demanda_nueva';

-- Slots are per provider. An existing bid counts as coverage but never as an
-- invitation. The same in-app notice may be recorded in both generations.
create function diime_private.matching_metricas(p_solicitud uuid)
returns table(internos integer,avisados integer,ofertantes integer,cubiertos integer,reservados integer)
language sql stable set search_path='' as $$
  with destinos as materialized (
    select * from diime_private.matching_destinos where solicitud_id=p_solicitud
  ), ofertas as materialized (
    select distinct profesional_id,empresa_id,
      case when empresa_id is null then 'u:'||profesional_id else 'e:'||empresa_id end as proveedor
    from public.ofertas where solicitud_id=p_solicitud and estado in ('pendiente','enviada','en_negociacion','aceptada')
  ), registrados as (
    select usuario_id from destinos where usuario_id is not null
    union
    select n.usuario_id from public.notificaciones n where n.tipo='demanda_nueva' and
      (n.metadata->>'solicitud_id'=p_solicitud::text or
       n.link='/demandas?solicitud='||p_solicitud||'&aspecto=demanda_nueva' or
       n.enlace='/demandas?solicitud='||p_solicitud||'&aspecto=demanda_nueva')
  ), cobertura as (
    select proveedor from ofertas
    union
    select coalesce('e:'||d.empresa_id,(select min(o.proveedor) from ofertas o where o.profesional_id=r.usuario_id),'u:'||r.usuario_id)
    from registrados r left join destinos d on d.usuario_id=r.usuario_id
    union
    select coalesce((select min(o.proveedor) from ofertas o
      join public.profiles u on u.id=o.profesional_id left join public.empresas e on e.id=o.empresa_id
      where lower(u.email)=d.email or lower(e.email_contacto)=d.email or lower(e.email)=d.email
        or regexp_replace(split_part(regexp_replace(lower(e.sitio_web),'^https?://',''), '/', 1),'^www\.','')=split_part(d.email,'@',2)),
      'mail:'||d.email)
    from destinos d where d.email is not null and d.estado='enviado'
  )
  select (select count(*)::int from registrados),
    (select count(*)::int from registrados)+(select count(*)::int from destinos where email is not null and estado='enviado'),
    (select count(distinct proveedor)::int from ofertas), (select count(*)::int from cobertura),
    (select count(*)::int from destinos where email is not null and estado in ('borrador','enviando','revision'));
$$;

create function diime_private.matching_exigir_admin() returns void
language plpgsql stable set search_path='' as $$
begin
  if not exists(select 1 from public.profiles p where p.id=auth.uid() and p.es_admin and p.cuenta_eliminada is null
    and not exists(select 1 from public.cuenta_restricciones r where r.usuario_id=p.id and r.suspendida))
  then raise exception 'Se requiere una cuenta de administración de Diime.' using errcode='42501'; end if;
end $$;

create function diime_private.matching_texto_valido(p_asunto text,p_cuerpo text) returns boolean
language sql immutable set search_path='' as $$
  -- JavaScript counts UTF-16 units and trims Unicode white space. Treat a
  -- supplementary code point as two units for the same limits as the editor.
  with texto as (
    select regexp_replace(p_asunto,U&'[\+010000-\+10FFFF]','xx','g') asunto,
      regexp_replace(p_cuerpo,U&'[\+010000-\+10FFFF]','xx','g') cuerpo,
      U&' \0009\000A\000B\000C\000D\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF' espacios
  )
  select coalesce(
    length(btrim(asunto,espacios))>=5 and length(asunto)<=150 and
    length(btrim(cuerpo,espacios))>=30 and length(cuerpo)<=3000 and
    p_asunto !~ '[[:cntrl:]]' and
    translate(replace(p_cuerpo,E'\r\n',E'\n'),E'\t\n','') !~ '[[:cntrl:]]' and
    (p_asunto||p_cuerpo) !~ U&'[\0080-\009F\2028-\202E\2066-\2069]',
    false) from texto
$$;

create or replace function diime_private.matching_solicitud_activa(p_solicitud uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.solicitudes s join public.profiles p on p.id=s.cliente_id
    where s.id=p_solicitud and s.estado='abierta' and s.categoria_id is not null and p.cuenta_eliminada is null
      and (s.actor_usuario_id is null or exists(select 1 from public.profiles a where a.id=s.actor_usuario_id and a.cuenta_eliminada is null))
      and not exists(select 1 from public.cuenta_restricciones r where r.suspendida and r.usuario_id in (s.cliente_id,s.actor_usuario_id))
  )
$$;

-- Request before job, then recipient and contact, in the same order used by a
-- request edit. A bid/close committed before a claim participates in its cap.
create or replace function diime_private.matching_bloquear(p_solicitud uuid,p_turno uuid) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.solicitudes where id=p_solicitud for share;
  if not diime_private.matching_solicitud_activa(p_solicitud) then return false; end if;
  perform 1 from diime_private.matching_procesos where solicitud_id=p_solicitud and turno=p_turno
    and estado='pendiente' and disponible>now() for update;
  return found;
end $$;

-- Available both to a worker under its lease and to an admin under the same
-- request lock. Neither can obtain a dispatch credential through this helper.
create function diime_private.matching_agregar_borrador(p_solicitud uuid,p_email text,p_nombre text,p_fuente_url text,
  p_evidencia text,p_asunto text,p_cuerpo text) returns uuid
language plpgsql set search_path='' as $$
declare direccion text:=lower(btrim(p_email)); dominio text:=split_part(direccion,'@',2); contacto diime_private.matching_contactos; nuevo uuid;
begin
  if direccion is null or length(direccion)>254 or direccion !~ '^[^@[:space:][:cntrl:]]+@[^@[:space:][:cntrl:]]+\.[^@[:space:][:cntrl:]]+$'
    or coalesce(p_fuente_url,'') !~ '^https://[^/@[:space:]]+([/?#][^[:space:]]*)?$'
    or regexp_replace(lower(split_part(substring(p_fuente_url from '^https://([^/?#]+)'),':',1)),'^www\.','')<>dominio
    or substring(p_fuente_url from '^https://([^/?#]+)') ~ '[:@]'
    or length(p_fuente_url)>2048 or length(btrim(coalesce(p_evidencia,''))) not between 1 and 6000 or length(coalesce(p_nombre,''))>180
    then raise exception 'Revisa el correo, la fuente y la evidencia del proveedor.' using errcode='22023'; end if;
  if (coalesce(p_asunto,'')<>'' or coalesce(p_cuerpo,'')<>'') and not diime_private.matching_texto_valido(p_asunto,p_cuerpo) then
    raise exception 'Revisa el asunto y el cuerpo de la invitación.' using errcode='22023'; end if;
  if diime_private.matching_ya_registrado(direccion,dominio) then return null; end if;
  insert into diime_private.matching_contactos(email) values(direccion) on conflict do nothing;
  select * into contacto from diime_private.matching_contactos where email=direccion for update;
  if contacto.baja or contacto.ultimo_contacto>now()-interval '30 days' or exists (
    select 1 from diime_private.matching_destinos d where d.email=direccion and d.solicitud_id<>p_solicitud
      and d.estado in ('borrador','enviando','revision') and diime_private.matching_solicitud_activa(d.solicitud_id)
  ) then return null; end if;
  insert into diime_private.matching_destinos(solicitud_id,email,nombre,fuente_url,evidencia,categoria,ubicacion,
    titulo,mensaje,link,asunto,cuerpo,estado)
    select s.id,direccion,coalesce(nullif(btrim(p_nombre),''),dominio),p_fuente_url,btrim(p_evidencia),c.nombre,s.ubicacion,
      s.titulo,'','/demandas?solicitud='||s.id,nullif(p_asunto,''),nullif(p_cuerpo,''),'borrador'
    from public.solicitudes s join public.categorias c on c.id=s.categoria_id where s.id=p_solicitud
    on conflict do nothing returning id into nuevo;
  return nuevo;
end $$;

create or replace function public.matching_preparar(p_solicitud uuid,p_turno uuid,p_fase text,p_candidatos jsonb) returns integer
language plpgsql security definer set search_path='' as $$
declare
  j diime_private.matching_procesos; s public.solicitudes; cat text; c record; item jsonb;
  cantidad integer; candidato uuid;
  asunto text; texto text; enlace text;
begin
  if not coalesce(diime_private.matching_bloquear(p_solicitud,p_turno),false) then raise exception 'Turno de matching no vigente'; end if;
  select * into j from diime_private.matching_procesos where solicitud_id=p_solicitud;
  select * into s from public.solicitudes where id=p_solicitud;
  select nombre into strict cat from public.categorias where id=s.categoria_id;
  select cubiertos + reservados into cantidad from diime_private.matching_metricas(p_solicitud);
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
      begin
        -- A failed/invalid generated text must not lose a verified lead.
        if not diime_private.matching_texto_valido(item->>'asunto',item->>'cuerpo') then
          item:=item-'asunto'-'cuerpo';
        end if;
        candidato:=diime_private.matching_agregar_borrador(s.id,item->>'email',item->>'nombre',item->>'fuenteUrl',
          item->>'evidencia',item->>'asunto',item->>'cuerpo');
        if candidato is not null then cantidad:=cantidad+1; end if;
      exception when invalid_parameter_value then
        continue;
      end;
    end loop;
    update diime_private.matching_procesos set externos_listos=true where solicitud_id=p_solicitud;
  elsif p_fase not in ('internos','externos') or (p_fase='externos' and not j.internos_listos) then
    raise exception 'Fase de matching inválida';
  end if;
  return cantidad;
end $$;

create or replace function public.matching_siguiente_envio(p_solicitud uuid,p_turno uuid,p_excluir uuid[] default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare d diime_private.matching_destinos;
begin
  if not coalesce(diime_private.matching_bloquear(p_solicitud,p_turno),false) then return null; end if;
  for d in select * from diime_private.matching_destinos where solicitud_id=p_solicitud and usuario_id is not null and estado='pendiente' and not (id=any(p_excluir))
    order by usuario_id nulls last,id for update
  loop
    if not exists(select 1 from public.matching_candidatos_demanda(p_solicitud) c where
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
    update diime_private.matching_destinos set primer_intento=coalesce(primer_intento,now()) where id=d.id;
    return jsonb_build_object('id',d.id,'email',d.email,'usuarioId',d.usuario_id,
      'categoria',d.categoria,'ubicacion',d.ubicacion,'titulo',d.titulo,'mensaje',d.mensaje,'link',d.link);
  end loop;
  return null;
end $$;

create or replace function public.matching_confirmar_envio(p_solicitud uuid,p_turno uuid,p_destino uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not coalesce(diime_private.matching_bloquear(p_solicitud,p_turno),false) then raise exception 'Turno de matching no vigente'; end if;
  update diime_private.matching_destinos set estado='enviado' where solicitud_id=p_solicitud and id=p_destino and usuario_id is not null and estado='pendiente';
end $$;

create or replace function public.matching_cerrar(p_solicitud uuid,p_turno uuid,p_error boolean) returns void
language plpgsql security definer set search_path='' as $$
begin
  update diime_private.matching_procesos j set turno=null,
    estado=case when p_error then 'pendiente' when exists(select 1 from diime_private.matching_destinos d
      where d.solicitud_id=j.solicitud_id and d.usuario_id is not null and d.estado='revision') then 'revision' else 'terminado' end,
    disponible=now() + interval '1 minute' * least(120,5*intentos)
    where j.solicitud_id=p_solicitud and j.turno=p_turno and
      (p_error or (j.internos_listos and j.externos_listos and not exists(select 1 from diime_private.matching_destinos d
        where d.solicitud_id=j.solicitud_id and d.usuario_id is not null and d.estado='pendiente')));
end $$;


-- Refresh drafts when their source request changes, including after the worker
-- has finished. The first dispatched snapshot is immutable for reconciliation.
create or replace function diime_private.actualizar_matching() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if row(new.titulo,new.descripcion,new.categoria_id,new.ubicacion,new.presupuesto_min,new.presupuesto_max)
    is not distinct from row(old.titulo,old.descripcion,old.categoria_id,old.ubicacion,old.presupuesto_min,old.presupuesto_max)
    then return new; end if;
  perform 1 from diime_private.matching_procesos where solicitud_id=new.id for update;
  if not found then return new; end if;
  update diime_private.matching_procesos set turno=null, disponible=now(), estado='pendiente', internos_listos=false, externos_listos=false
    where solicitud_id=new.id and not solo_manual and (estado='pendiente' or exists(
      select 1 from diime_private.matching_destinos where solicitud_id=new.id and estado='borrador'));
  delete from diime_private.matching_destinos where solicitud_id=new.id and estado='borrador';
  update diime_private.matching_destinos set estado=case when primer_intento is null then 'omitido' else 'revision' end
    where solicitud_id=new.id and estado in ('enviando','pendiente');
  return new;
end $$;

create function diime_private.matching_ficha(p_solicitud uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('id',s.id,'titulo',s.titulo,'categoria',c.nombre,'ubicacion',s.ubicacion,
    'avisados',m.avisados,'internos',m.internos,'ofertantes',m.ofertantes,'cubiertos',m.cubiertos,'reservados',m.reservados,
    'puestos',coalesce((select jsonb_agg(jsonb_build_object(
      'id',d.id,'estado',case when d.estado='enviando' and d.primer_intento<=now()-interval '23 hours' then 'revision' else d.estado end,
      'email',d.email,'nombre',coalesce(d.nombre,split_part(d.email,'@',2)),'fuenteUrl',d.fuente_url,'evidencia',d.evidencia,
      'asunto',coalesce(d.asunto,''),'cuerpo',coalesce(d.cuerpo,''),'tokenBaja',contacto.token_baja,'version',d.version,
      'reservaHasta',d.reserva_hasta,'reintentable',d.estado='enviando' and d.reserva_hasta<=now() and d.primer_intento>now()-interval '23 hours')
      order by d.id) from diime_private.matching_destinos d join diime_private.matching_contactos contacto on contacto.email=d.email
      where d.solicitud_id=s.id),'[]'::jsonb))
  from public.solicitudes s join public.categorias c on c.id=s.categoria_id
  cross join lateral diime_private.matching_metricas(s.id) m where s.id=p_solicitud;
$$;

create function public.admin_matching_solicitudes(p_limite integer default 30,p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform diime_private.matching_exigir_admin();
  return coalesce((select jsonb_agg(diime_private.matching_ficha(t.id) order by t.created_at desc,t.id) from (
    select s.id,s.created_at from public.solicitudes s
    where s.estado='abierta' and diime_private.matching_solicitud_activa(s.id)
      and (select cubiertos from diime_private.matching_metricas(s.id))<3
    order by s.created_at desc,s.id limit greatest(1,least(100,coalesce(p_limite,30))) offset greatest(0,coalesce(p_offset,0))
  ) t),'[]'::jsonb);
end $$;

create function public.admin_matching_contexto(p_solicitud uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform diime_private.matching_exigir_admin();
  return (select diime_private.matching_ficha(s.id)||jsonb_build_object('descripcion',s.descripcion)
    from public.solicitudes s where s.id=p_solicitud and diime_private.matching_solicitud_activa(s.id));
end $$;

create function public.admin_matching_agregar(p_solicitud uuid,p_email text,p_nombre text,p_fuente_url text,p_evidencia text,p_asunto text,p_cuerpo text)
returns uuid language plpgsql security definer set search_path='' as $$
declare nuevo uuid; ocupados integer;
begin
  perform diime_private.matching_exigir_admin();
  perform 1 from public.solicitudes where id=p_solicitud for share;
  if not diime_private.matching_solicitud_activa(p_solicitud) then
    raise exception 'La solicitud ya no está disponible.' using errcode='55000'; end if;
  -- Historical requests get a manual dossier without re-queuing the initial notifications.
  insert into diime_private.matching_procesos(solicitud_id,estado,internos_listos,externos_listos,solo_manual)
    values(p_solicitud,'terminado',true,true,true) on conflict do nothing;
  perform 1 from diime_private.matching_procesos where solicitud_id=p_solicitud for update;
  select cubiertos+reservados into ocupados from diime_private.matching_metricas(p_solicitud);
  if ocupados>=3 then raise exception 'Ya están cubiertas todas las plazas.' using errcode='55000'; end if;
  nuevo:=diime_private.matching_agregar_borrador(p_solicitud,p_email,p_nombre,p_fuente_url,p_evidencia,p_asunto,p_cuerpo);
  if nuevo is null then raise exception 'Proveedor duplicado o contacto no admisible.' using errcode='23505'; end if;
  return nuevo;
end $$;

create function diime_private.matching_bloquear_destino(p_destino uuid) returns void
language plpgsql set search_path='' as $$
declare solicitud uuid;
begin
  select solicitud_id into solicitud from diime_private.matching_destinos where id=p_destino and email is not null;
  if not found then raise exception 'No se encontró el destinatario.' using errcode='22023'; end if;
  perform 1 from public.solicitudes where id=solicitud for share;
  perform 1 from diime_private.matching_procesos where solicitud_id=solicitud for update;
  perform 1 from diime_private.matching_destinos where id=p_destino for update;
  if not found then raise exception 'Esta propuesta ha cambiado.' using errcode='40001'; end if;
end $$;

create function public.admin_matching_guardar(p_destino uuid,p_version uuid,p_asunto text,p_cuerpo text) returns uuid
language plpgsql security definer set search_path='' as $$
declare d diime_private.matching_destinos;
begin
  perform diime_private.matching_exigir_admin();
  perform diime_private.matching_bloquear_destino(p_destino);
  select * into strict d from diime_private.matching_destinos where id=p_destino;
  if d.estado<>'borrador' or not diime_private.matching_solicitud_activa(d.solicitud_id) then
    raise exception 'Este borrador ya no admite cambios.' using errcode='55000'; end if;
  if d.version is distinct from p_version then raise exception 'El borrador ha cambiado. Recarga antes de guardar.' using errcode='40001'; end if;
  if not diime_private.matching_texto_valido(p_asunto,p_cuerpo) then raise exception 'Revisa el asunto y el cuerpo de la invitación.' using errcode='22023'; end if;
  if row(d.asunto,d.cuerpo) is distinct from row(p_asunto,p_cuerpo) then
    update diime_private.matching_destinos set asunto=p_asunto,cuerpo=p_cuerpo,version=gen_random_uuid()
      where id=d.id returning version into d.version;
  end if;
  return d.version;
end $$;

create function public.admin_matching_reclamar(p_destino uuid,p_version uuid,p_asunto text default null,p_cuerpo text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare d diime_private.matching_destinos; contacto diime_private.matching_contactos; plazas integer; estado_final text;
begin
  perform diime_private.matching_exigir_admin();
  perform diime_private.matching_bloquear_destino(p_destino);
  select * into strict d from diime_private.matching_destinos where id=p_destino;
  if d.estado in ('enviado','revision','omitido') then return jsonb_build_object('id',d.id,'estado',d.estado); end if;
  if d.estado='enviando' and d.primer_intento<=now()-interval '23 hours' then
    update diime_private.matching_destinos set estado='revision' where id=d.id;
    return jsonb_build_object('id',d.id,'estado','revision');
  end if;
  if d.estado='enviando' and d.reserva_hasta>now() then return jsonb_build_object('id',d.id,'estado','enviando'); end if;
  select * into strict contacto from diime_private.matching_contactos where email=d.email for update;
  select m.cubiertos+(select count(*) from diime_private.matching_destinos o where o.solicitud_id=d.solicitud_id
    and o.id<>d.id and o.email is not null and o.estado in ('enviando','revision')) into plazas
    from diime_private.matching_metricas(d.solicitud_id) m;
  if not diime_private.matching_solicitud_activa(d.solicitud_id) or contacto.baja or plazas>=3
    or (d.primer_intento is null and contacto.ultimo_contacto>now()-interval '30 days')
    or diime_private.matching_ya_registrado(d.email,split_part(d.email,'@',2)) then
    estado_final:=case when d.primer_intento is null then 'omitido' else 'revision' end;
    update diime_private.matching_destinos set estado=estado_final where id=d.id;
    return jsonb_build_object('id',d.id,'estado',estado_final);
  end if;
  if d.version is distinct from p_version then raise exception 'El borrador ha cambiado. Recarga antes de enviarlo.' using errcode='40001'; end if;
  if p_asunto is not null or p_cuerpo is not null then
    if d.estado='enviando' and row(d.asunto,d.cuerpo) is distinct from row(p_asunto,p_cuerpo) then
      raise exception 'No se puede cambiar una invitación cuyo envío está en curso.' using errcode='55000'; end if;
    d.asunto:=p_asunto; d.cuerpo:=p_cuerpo;
  end if;
  if not diime_private.matching_texto_valido(d.asunto,d.cuerpo) then
    raise exception 'Revisa el asunto y el cuerpo de la invitación antes de enviarla.' using errcode='22023'; end if;
  if d.primer_intento is null then
    update diime_private.matching_contactos set ultimo_contacto=now() where email=d.email;
  end if;
  update diime_private.matching_destinos set estado='enviando',asunto=d.asunto,cuerpo=d.cuerpo,aprobado_por=coalesce(aprobado_por,auth.uid()),
    primer_intento=coalesce(primer_intento,now()),reserva_hasta=now()+interval '3 minutes',envio_token=coalesce(envio_token,gen_random_uuid())
    where id=d.id returning * into d;
  return jsonb_build_object('id',d.id,'estado','reclamado','solicitudId',d.solicitud_id,'tokenEnvio',d.envio_token,
    'email',d.email,'tokenBaja',contacto.token_baja,'asunto',d.asunto,'cuerpo',d.cuerpo,'categoria',d.categoria,'ubicacion',d.ubicacion);
end $$;

create function public.matching_confirmar_manual(p_destino uuid,p_token uuid,p_proveedor_id text) returns void
language plpgsql security definer set search_path='' as $$
declare d diime_private.matching_destinos;
begin
  select * into d from diime_private.matching_destinos where id=p_destino and email is not null for update;
  if not found or p_token is null or d.envio_token is distinct from p_token or length(btrim(coalesce(p_proveedor_id,''))) not between 1 and 255 then
    raise exception 'Confirmación de invitación no válida.' using errcode='22023'; end if;
  if d.estado='enviado' and d.proveedor_envio_id=p_proveedor_id then return; end if;
  if d.estado not in ('enviando','revision') then raise exception 'Esta invitación no tiene ese envío pendiente.' using errcode='55000'; end if;
  -- Provider acceptance is an external fact even if the request has since closed.
  update diime_private.matching_destinos set estado='enviado',proveedor_envio_id=p_proveedor_id,reserva_hasta=null where id=d.id;
end $$;

create or replace function public.estado_matching_mis_solicitudes(p_solicitudes uuid[])
returns table(solicitud_id uuid,estado text,avisados integer)
language sql stable security definer set search_path='' as $$
  select s.id,case
    when exists(select 1 from diime_private.matching_destinos d where d.solicitud_id=s.id and
      (d.estado='revision' or (d.estado='enviando' and d.primer_intento<=now()-interval '23 hours'))) then 'revision'
    when m.cubiertos<3 and (j.estado='pendiente' or m.reservados>0) then 'pendiente'
    when m.avisados=0 and m.ofertantes>0 then 'con_ofertas'
    else coalesce(j.estado,'terminado') end,
    m.avisados
  from public.solicitudes s join public.profiles titular on titular.id=s.cliente_id and titular.cuenta_eliminada is null
  left join diime_private.matching_procesos j on j.solicitud_id=s.id
  cross join lateral diime_private.matching_metricas(s.id) m
  where s.cliente_id=auth.uid() and s.id=any(p_solicitudes) and s.estado='abierta'
    and (j.solicitud_id is not null or m.cubiertos>0);
$$;

revoke all on function diime_private.matching_metricas(uuid),diime_private.matching_exigir_admin(),
  diime_private.matching_texto_valido(text,text),diime_private.matching_agregar_borrador(uuid,text,text,text,text,text,text),
  diime_private.matching_ficha(uuid),diime_private.matching_bloquear_destino(uuid),
  public.admin_matching_solicitudes(integer,integer),public.admin_matching_contexto(uuid),
  public.admin_matching_agregar(uuid,text,text,text,text,text,text),public.admin_matching_guardar(uuid,uuid,text,text),
  public.admin_matching_reclamar(uuid,uuid,text,text),public.matching_confirmar_manual(uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_matching_solicitudes(integer,integer),public.admin_matching_contexto(uuid),
  public.admin_matching_agregar(uuid,text,text,text,text,text,text),public.admin_matching_guardar(uuid,uuid,text,text),
  public.admin_matching_reclamar(uuid,uuid,text,text) to authenticated;
grant execute on function public.matching_confirmar_manual(uuid,uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
