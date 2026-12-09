begin;

-- Used both to shortlist real providers and to recheck the selected contacts
-- immediately before saving invitations. Only the internal worker can call it.
create function public.matching_candidatos_demanda(p_solicitud_id uuid)
returns table (
  usuario_id uuid, empresa_id uuid, titulo text, descripcion text, habilidades jsonb,
  categorias text[], experiencia integer, trabajos bigint
) language sql stable security definer set search_path = '' as $$
  with demanda as (
    select s.id, s.cliente_id, s.actor_usuario_id, s.empresa_id, c.nombre as categoria,
      -- Current forms store a province. Legacy "localidad, provincia" and
      -- "localidad (provincia)" are accepted without guessing from substrings.
      translate(lower(btrim(regexp_replace(rtrim(btrim(s.ubicacion), ') '), '^.*[,;(]', ''))),
        'áéíóúü', 'aeiouu') as provincia,
      nullif(s.presupuesto_min, 0) as desde,
      coalesce(nullif(s.presupuesto_max, 0), nullif(s.presupuesto_min, 0)) as hasta
    from public.solicitudes s
    join public.categorias c on c.id = s.categoria_id
    join public.profiles cliente on cliente.id = s.cliente_id and cliente.cuenta_eliminada is null
    where s.id = p_solicitud_id and s.estado = 'abierta' and btrim(s.ubicacion) <> ''
      and not exists (select 1 from public.cuenta_restricciones r
        where r.suspendida and r.usuario_id in (s.cliente_id, s.actor_usuario_id))
  ), contactos_propios as (
    select d.cliente_id as id from demanda d
    union select d.actor_usuario_id from demanda d where d.actor_usuario_id is not null
    union select m.usuario_id from demanda d join public.empresa_miembros m
      on m.empresa_id = d.empresa_id and m.estado = 'activo'
    union select e.propietario_id from demanda d join public.empresas e on e.id = d.empresa_id
  ), entidades as (
    select p.id as usuario_id, null::uuid as empresa_id, p.titulo, perfil.bio as descripcion,
      to_jsonb(p.habilidades) as habilidades, p.categorias_interes as categorias,
      p."años_experiencia" as experiencia, p.total_trabajos::bigint as trabajos,
      p.provincias_cobertura as provincias, p.presupuesto_min_interes as minimo, p.presupuesto_max_interes as maximo
    from demanda d
    join public.profesionales p on p.disponible and p.categorias_interes @> array[d.categoria]
    join public.profiles perfil on perfil.id = p.id and perfil.verificado and perfil.cuenta_eliminada is null
    union all
    select contacto.usuario_id, e.id, e.titulo, e.descripcion, to_jsonb(e.habilidades), e.servicios,
      e.anos_experiencia, (select count(*) from public.trabajos t where t.empresa_proveedora_id = e.id and t.estado = 'completado'),
      e.provincias, e.presupuesto_min_interes, e.presupuesto_max_interes
    from demanda d
    join public.empresas e on e.disponible and e.estado_verificacion = 'verificada' and e.servicios @> array[d.categoria]
    join public.profiles titular on titular.id = e.propietario_id and titular.cuenta_eliminada is null
    cross join lateral (
      select m.usuario_id from public.empresa_miembros m
      join public.profiles perfil on perfil.id = m.usuario_id and perfil.cuenta_eliminada is null
      where m.empresa_id = e.id and m.estado = 'activo' and m.permisos @> '{"presupuestos":true}'
        and not exists (select 1 from contactos_propios propio where propio.id = m.usuario_id)
        and not exists (select 1 from public.cuenta_restricciones r where r.usuario_id = m.usuario_id and r.suspendida)
        and not exists (select 1 from public.ofertas o where o.solicitud_id = d.id and o.profesional_id = m.usuario_id)
      order by (m.usuario_id = e.propietario_id) desc, (m.rol = 'administrador') desc, m.usuario_id
      limit 1
    ) contacto
    where e.id is distinct from d.empresa_id
      and not exists (select 1 from contactos_propios propio where propio.id = e.propietario_id)
      and not exists (select 1 from public.empresa_miembros m where m.empresa_id = e.id
        and m.estado = 'activo' and m.usuario_id in (d.cliente_id, d.actor_usuario_id))
      and not exists (select 1 from public.cuenta_restricciones r where r.usuario_id = e.propietario_id and r.suspendida)
      and not exists (select 1 from public.ofertas o where o.solicitud_id = d.id and o.empresa_id = e.id)
  )
  select distinct on (p.usuario_id) p.usuario_id, p.empresa_id, p.titulo, p.descripcion, p.habilidades,
    p.categorias, p.experiencia, p.trabajos
  from entidades p cross join demanda d
  where not exists (select 1 from contactos_propios propio where propio.id = p.usuario_id)
    and not exists (select 1 from public.cuenta_restricciones r where r.usuario_id = p.usuario_id and r.suspendida)
    and not exists (select 1 from public.ofertas o where o.solicitud_id = d.id and o.profesional_id = p.usuario_id)
    and exists (select 1 from unnest(p.provincias) zona
      where btrim(zona) <> '' and translate(lower(btrim(zona)), 'áéíóúü', 'aeiouu') = d.provincia)
    and (p.maximo is null or d.desde is null or p.maximo >= d.desde)
    and (p.minimo is null or d.hasta is null or p.minimo <= d.hasta)
    and (d.desde is null or d.hasta is null or d.desde <= d.hasta)
    and (p.minimo is null or p.maximo is null or p.minimo <= p.maximo)
  order by p.usuario_id, p.empresa_id nulls last;
$$;
revoke all on function public.matching_candidatos_demanda(uuid) from public, anon, authenticated;
grant execute on function public.matching_candidatos_demanda(uuid) to service_role;

commit;
