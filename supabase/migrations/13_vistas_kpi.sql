-- =====================================================================
-- 13_vistas_kpi.sql — Tablero y KPIs
-- Solo vistas de lectura: no hay tablas nuevas ni funciones que escriban.
-- Todas con security_invoker: se apoyan en el RLS de las tablas (inv_puede_ver).
-- La de mantenimiento vencido/próximo ya existe (inv_equipos_mantenimiento, migración 10).
-- Las pantallas ponen los cortes: 7 días (remitos) y 6 meses (sin movimiento).
-- =====================================================================

-- 1. Disponibilidad por ubicación (equipos activos). Los que están en
--    tránsito van aparte, así las cinco columnas suman el total.
create view public.inv_kpi_disponibilidad with (security_invoker = true) as
select
  u.empresa, u.id as ubicacion_id, u.codigo as ubicacion_codigo, u.nombre as ubicacion_nombre,
  count(e.id) as total,
  count(e.id) filter (where e.remito_en_transito_id is null and e.estado = 'Disponible')         as disponibles,
  count(e.id) filter (where e.remito_en_transito_id is null and e.estado = 'En uso')             as en_uso,
  count(e.id) filter (where e.remito_en_transito_id is null and e.estado = 'En reparación')      as en_reparacion,
  count(e.id) filter (where e.remito_en_transito_id is null and e.estado = 'Fuera de servicio')  as fuera_de_servicio,
  count(e.id) filter (where e.remito_en_transito_id is not null)                                 as en_transito
from public.inv_ubicaciones u
left join public.inv_equipos e on e.ubicacion_id = u.id and e.empresa = u.empresa and e.activo
where u.activo or e.id is not null
group by u.empresa, u.id, u.codigo, u.nombre;

-- 2. Stock bajo mínimo: líneas con mínimo cargado y cantidad por debajo.
create view public.inv_kpi_stock_bajo_minimo with (security_invoker = true) as
select
  s.id as stock_id, s.empresa, s.articulo_id, a.nombre as articulo_nombre, a.unidad_medida,
  s.ubicacion_id, u.codigo as ubicacion_codigo, u.nombre as ubicacion_nombre,
  s.lugar_id, l.nombre as lugar_nombre,
  s.cantidad, s.minimo, s.minimo - s.cantidad as faltante
from public.inv_stock s
join public.inv_catalogo a    on a.id = s.articulo_id and a.empresa = s.empresa
join public.inv_ubicaciones u on u.id = s.ubicacion_id and u.empresa = s.empresa
left join public.inv_lugares l on l.id = s.lugar_id
where s.minimo > 0 and s.cantidad < s.minimo;

-- 3. Remitos pendientes (Emitido) y días sin confirmar, con la fecha de Argentina.
create view public.inv_kpi_remitos_pendientes with (security_invoker = true) as
select
  r.id as remito_id, r.empresa, r.numero,
  r.origen_id,  uo.codigo as origen_codigo,  uo.nombre as origen_nombre,
  r.destino_id, ud.codigo as destino_codigo, ud.nombre as destino_nombre,
  r.transportista, r.created_at as emitido_el,
  public.inv_hoy() - (r.created_at at time zone 'America/Argentina/Buenos_Aires')::date as dias_pendiente,
  (select count(*) from public.inv_remito_items i where i.remito_id = r.id) as items
from public.inv_remitos r
join public.inv_ubicaciones uo on uo.id = r.origen_id  and uo.empresa = r.empresa
join public.inv_ubicaciones ud on ud.id = r.destino_id and ud.empresa = r.empresa
where r.estado = 'Emitido';

-- 4. Stock en tránsito: lo enviado en remitos Emitido, por artículo y destino.
create view public.inv_kpi_stock_en_transito with (security_invoker = true) as
select
  r.empresa, i.articulo_id, a.nombre as articulo_nombre, a.unidad_medida,
  r.destino_id, ud.codigo as destino_codigo, ud.nombre as destino_nombre,
  sum(i.cantidad) as cantidad, count(distinct r.id) as remitos
from public.inv_remito_items i
join public.inv_remitos r      on r.id = i.remito_id
join public.inv_catalogo a     on a.id = i.articulo_id and a.empresa = r.empresa
join public.inv_ubicaciones ud on ud.id = r.destino_id and ud.empresa = r.empresa
where r.estado = 'Emitido' and i.stock_origen_id is not null
group by r.empresa, i.articulo_id, a.nombre, a.unidad_medida, r.destino_id, ud.codigo, ud.nombre;

-- 5. Pérdidas por mes (hora de Argentina) y motivo normalizado
--    (minúsculas, sin espacios de más). Equipos se cuentan de a uno;
--    stock suma su cantidad (unidades de medida distintas: ver "movimientos").
create view public.inv_kpi_perdidas_mensual with (security_invoker = true) as
select
  m.empresa,
  date_trunc('month', m.created_at at time zone 'America/Argentina/Buenos_Aires')::date as mes,
  lower(regexp_replace(btrim(m.motivo), '\s+', ' ', 'g')) as motivo,
  count(*) filter (where m.equipo_id is not null)                        as equipos,
  coalesce(sum(m.cantidad) filter (where m.equipo_id is null), 0)        as cantidad_stock,
  count(*)                                                               as movimientos
from public.inv_movimientos m
where m.tipo = 'PERDIDA'
group by m.empresa, 2, 3;

-- 6. Equipos activos y su último movimiento operativo (sin EDICION);
--    si no tienen, la fecha de alta. El corte (6 meses) lo pone la pantalla.
create view public.inv_kpi_sin_movimiento with (security_invoker = true) as
select
  e.id as equipo_id, e.empresa, e.codigo, e.articulo_id, a.nombre as articulo_nombre,
  e.ubicacion_id, u.codigo as ubicacion_codigo, u.nombre as ubicacion_nombre,
  e.estado, e.remito_en_transito_id,
  coalesce(m.ultimo, e.created_at) as ultimo_movimiento,
  public.inv_hoy() - (coalesce(m.ultimo, e.created_at) at time zone 'America/Argentina/Buenos_Aires')::date
    as dias_sin_movimiento
from public.inv_equipos e
join public.inv_catalogo a    on a.id = e.articulo_id and a.empresa = e.empresa
join public.inv_ubicaciones u on u.id = e.ubicacion_id and u.empresa = e.empresa
left join (select equipo_id, max(created_at) as ultimo
             from public.inv_movimientos
            where equipo_id is not null and tipo <> 'EDICION'
            group by equipo_id) m on m.equipo_id = e.id
where e.activo;

-- Permisos: solo usuarios con sesión (nunca anon).
revoke all on public.inv_kpi_disponibilidad, public.inv_kpi_stock_bajo_minimo,
              public.inv_kpi_remitos_pendientes, public.inv_kpi_stock_en_transito,
              public.inv_kpi_perdidas_mensual, public.inv_kpi_sin_movimiento
  from public, anon;
grant select on public.inv_kpi_disponibilidad, public.inv_kpi_stock_bajo_minimo,
                public.inv_kpi_remitos_pendientes, public.inv_kpi_stock_en_transito,
                public.inv_kpi_perdidas_mensual, public.inv_kpi_sin_movimiento
  to authenticated;

-- ---------------------------------------------------------------------
-- Comentarios
-- ---------------------------------------------------------------------
comment on view public.inv_kpi_disponibilidad is
  'Equipos activos por ubicación y estado; los que están en tránsito van aparte (las columnas suman el total).';
comment on view public.inv_kpi_stock_bajo_minimo is
  'Líneas de stock con mínimo cargado y cantidad por debajo del mínimo.';
comment on view public.inv_kpi_remitos_pendientes is
  'Remitos Emitidos con los días que llevan sin confirmar (fecha de Argentina).';
comment on view public.inv_kpi_stock_en_transito is
  'Stock enviado en remitos Emitidos, por artículo y destino.';
comment on view public.inv_kpi_perdidas_mensual is
  'Pérdidas por mes (hora de Argentina) y motivo normalizado (minúsculas, sin espacios de más).';
comment on view public.inv_kpi_sin_movimiento is
  'Equipos activos con su último movimiento operativo (sin EDICION) o, si no tienen, la fecha de alta.';
