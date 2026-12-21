-- Las versiones del plan pertenecen a la oferta, también con pago único.
-- El borrado definitivo de una demanda sin contrato ya borra sus ofertas.
-- Las mismas guardas de solicitudes y ofertas protegen el historial contractual.
alter table public.ofertas_planes_hitos
  drop constraint ofertas_planes_hitos_oferta_id_fkey,
  add constraint ofertas_planes_hitos_oferta_id_fkey
    foreign key (oferta_id) references public.ofertas(id) on delete cascade;
