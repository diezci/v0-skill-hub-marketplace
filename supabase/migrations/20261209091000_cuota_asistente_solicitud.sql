-- Una sola fila por usuario, sin conservar conversaciones ni borradores.
create table public.asistente_solicitud_cuota (
  usuario_id uuid primary key references auth.users(id) on delete cascade,
  inicio timestamptz not null,
  consultas smallint not null check (consultas between 1 and 20)
);
alter table public.asistente_solicitud_cuota enable row level security;
revoke all on table public.asistente_solicitud_cuota from public, anon, authenticated;

create function public.consumir_cuota_asistente_solicitud()
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  ahora timestamptz := statement_timestamp();
begin
  if actor is null or coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then
    return false;
  end if;

  insert into public.asistente_solicitud_cuota as cuota (usuario_id, inicio, consultas)
    values (actor, ahora, 1)
    on conflict (usuario_id) do update set
      inicio = case when cuota.inicio <= ahora - interval '1 hour' then ahora else cuota.inicio end,
      consultas = case when cuota.inicio <= ahora - interval '1 hour' then 1 else cuota.consultas + 1 end
    where cuota.inicio <= ahora - interval '1 hour' or cuota.consultas < 20;
  return found;
end;
$$;
revoke all on function public.consumir_cuota_asistente_solicitud() from public, anon;
grant execute on function public.consumir_cuota_asistente_solicitud() to authenticated;
