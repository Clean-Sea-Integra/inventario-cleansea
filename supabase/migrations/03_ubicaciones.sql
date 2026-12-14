-- =====================================================================
-- 03 · Ubicaciones definitivas
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- Reemplaza las 7 bases iniciales de 02_maestros.sql (tomadas del módulo
-- viejo) por las 19 ubicaciones de los datos reales:
--   - Las 6 que siguen (SF, BA, SL, BRM, ZC, BB) conservan su id; se
--     actualiza el nombre si cambió (ZC pasa a "Zárate / Campana").
--   - Se agregan las 13 nuevas.
--   - Se elimina Rosales (RO): no aparece en los datos reales.
-- Las "terminales" del Excel no son ubicaciones: se cargan como lugares.
-- Los nombres se pueden cambiar después desde /admin.
--
-- Depende de 02_maestros.sql.
-- =====================================================================

begin;

-- Rosales no se puede borrar si ya tiene lugares cargados.
do $$
begin
  if exists (
    select 1
    from public.inv_lugares l
    join public.inv_ubicaciones u on u.id = l.ubicacion_id
    where u.empresa = 'cleansea' and u.codigo = 'RO'
  ) then
    raise exception 'Rosales (RO) tiene lugares cargados: no se puede eliminar.';
  end if;
end $$;

-- Alta o actualización de las 19 ubicaciones.
insert into public.inv_ubicaciones (empresa, codigo, nombre, tipo) values
  ('cleansea', 'AS',   'Arroyo Seco',        'base'),
  ('cleansea', 'BA',   'Barranqueras',       'base'),
  ('cleansea', 'BB',   'Bahía Blanca',       'base'),
  ('cleansea', 'BRM',  'BRM',                'base'),
  ('cleansea', 'CAM',  'Camarones',          'base'),
  ('cleansea', 'CR',   'Comodoro Rivadavia', 'base'),
  ('cleansea', 'K171', 'KM 171',             'base'),
  ('cleansea', 'LP',   'La Plata',           'base'),
  ('cleansea', 'LPZ',  'La Paz',             'base'),
  ('cleansea', 'MDP',  'Mar del Plata',      'base'),
  ('cleansea', 'NEC',  'Necochea',           'base'),
  ('cleansea', 'PLY',  'Punta Loyola',       'base'),
  ('cleansea', 'ROS',  'Rosario',            'base'),
  ('cleansea', 'SF',   'San Fernando',       'base'),
  ('cleansea', 'SL',   'San Lorenzo',        'base'),
  ('cleansea', 'SN',   'San Nicolás',        'base'),
  ('cleansea', 'USH',  'Ushuaia',            'base'),
  ('cleansea', 'VC',   'Villa Constitución', 'base'),
  ('cleansea', 'ZC',   'Zárate / Campana',   'base')
on conflict (empresa, codigo) do update
  set nombre = excluded.nombre,
      tipo   = excluded.tipo;

-- Se elimina lo que no está en la lista (hoy, solo Rosales).
delete from public.inv_ubicaciones
where empresa = 'cleansea'
  and codigo not in ('AS', 'BA', 'BB', 'BRM', 'CAM', 'CR', 'K171', 'LP', 'LPZ', 'MDP',
                     'NEC', 'PLY', 'ROS', 'SF', 'SL', 'SN', 'USH', 'VC', 'ZC');

-- Control final: tienen que quedar exactamente 19.
do $$
declare
  n integer;
begin
  select count(*) into n from public.inv_ubicaciones where empresa = 'cleansea';
  if n <> 19 then
    raise exception 'Se esperaban 19 ubicaciones y hay %.', n;
  end if;
end $$;

commit;
