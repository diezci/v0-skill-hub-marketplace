begin;

-- The existing RPCs enforce company membership, team permissions and verified invitations.
grant execute on function
  public.vincular_mi_empresa(text,text,text,text,text,text,text),
  diime_private.vincular_empresa(text,text,text,text,text,text,text),
  public.empresa_crear_invitacion(text,text,text,jsonb,boolean),
  diime_private.empresa_crear_invitacion(text,text,text,jsonb,boolean),
  public.empresa_aceptar_invitacion(text),
  diime_private.empresa_aceptar_invitacion(text)
  to authenticated;

notify pgrst,'reload schema';
commit;
