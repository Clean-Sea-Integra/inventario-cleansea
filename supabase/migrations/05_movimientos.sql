-- =====================================================================
-- 05 · Historial de movimientos
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- Qué crea:
--   inv_movimientos             historial inmutable de todo cambio en equipos y stock.
--   inv_movimientos_inmutable   trigger que bloquea modificar, borrar y vaciar el historial.
--   inv_resetear_datos          se reemplaza para que también vacíe el historial
--                               (la migración 04 no se edita).
--
-- Criterios:
--   - Trae ya todos los tipos de equipo y de stock: la 08 no la modifica.
--   - Cada movimiento es de un equipo, o de un artículo con su cantidad. Nunca de los dos.
--   - Motivo obligatorio en BAJA, PERDIDA y AJUSTE.
--   - Solo inserción, y solo desde las funciones del servidor (RPC). Sin updated_at.
--   - Borrar solo se permite durante el reseteo Y con el entorno en desarrollo
--     (las dos cosas). Modificar y vaciar con truncate, nunca.
--   - La columna remito_id se agrega con los remitos (migración 09).
--
-- Seguridad: usuarios con perfil LEEN el historial. Nadie escribe desde la app.
-- Depende de 01, 02, 03 y 04.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Movimientos
--    "Quién" es creado_por y "cuándo" es created_at.
-- ---------------------------------------------------------------------
create table public.inv_movimientos (
  id               uuid primary key default gen_random_uuid(),
  empresa          text not null default 'cleansea'
                   check (empresa in ('cleansea', 'pl')),
  tipo             text not null
                   check (tipo in (
                     -- solo equipos
                     'ALTA', 'EDICION', 'CAMBIO_ESTADO', 'BAJA', 'REVIVIR', 'MANTENIMIENTO',
                     -- solo stock
                     'INGRESO', 'CONSUMO', 'AJUSTE',
                     -- equipos y stock
                     'TRASLADO_SALIDA', 'TRASLADO_ENTRADA', 'PERDIDA'
                   )),
  -- Sujeto del movimiento: un equipo, o un artículo con su cantidad.
  equipo_id        uuid references public.inv_equipos (id) on delete restrict,
  articulo_id      uuid,
  -- Cantidad movida, en la unidad de medida del artículo. Siempre positiva,
  -- salvo en AJUSTE, donde es la diferencia con signo (+ suma, - resta).
  cantidad         numeric(12, 2),
  origen_id        uuid,
  destino_id       uuid,
  -- Solo para equipos (CAMBIO_ESTADO, MANTENIMIENTO, etc.).
  estado_anterior  text check (estado_anterior in ('Disponible', 'En uso', 'En reparación', 'Fuera de servicio')),
  estado_nuevo     text check (estado_nuevo    in ('Disponible', 'En uso', 'En reparación', 'Fuera de servicio')),
  -- Qué cambió: {"campo": {"antes": ..., "despues": ...}, ...}
  cambios          jsonb check (jsonb_typeof(cambios) = 'object'),
  motivo           text,
  observaciones    text,
  created_at       timestamptz not null default now(),
  -- Restrict (y no "set null"): poner en null sería modificar el historial,
  -- que el trigger bloquea. Un usuario con movimientos no se borra: se le
  -- quita el perfil.
  creado_por       uuid default auth.uid()
                   references auth.users (id) on delete restrict,

  foreign key (articulo_id, empresa)
    references public.inv_catalogo (id, empresa) on delete restrict,
  foreign key (origen_id, empresa)
    references public.inv_ubicaciones (id, empresa) on delete restrict,
  foreign key (destino_id, empresa)
    references public.inv_ubicaciones (id, empresa) on delete restrict,

  -- Equipo, o artículo + cantidad. Nunca los dos, nunca ninguno.
  constraint inv_movimientos_sujeto check (
    (equipo_id is not null and articulo_id is null and cantidad is null)
    or (equipo_id is null and articulo_id is not null and cantidad is not null)
  ),
  -- Cada tipo con su sujeto.
  constraint inv_movimientos_tipo_sujeto check (
    (equipo_id is not null and tipo in ('ALTA', 'EDICION', 'CAMBIO_ESTADO', 'BAJA', 'REVIVIR',
                                        'MANTENIMIENTO', 'TRASLADO_SALIDA', 'TRASLADO_ENTRADA', 'PERDIDA'))
    or (articulo_id is not null and tipo in ('INGRESO', 'CONSUMO', 'AJUSTE',
                                             'TRASLADO_SALIDA', 'TRASLADO_ENTRADA', 'PERDIDA'))
  ),
  constraint inv_movimientos_cantidad check (
    cantidad is null
    or (tipo = 'AJUSTE' and cantidad <> 0)
    or (tipo <> 'AJUSTE' and cantidad > 0)
  ),
  -- Los estados son solo de equipos.
  constraint inv_movimientos_estados check (
    equipo_id is not null or (estado_anterior is null and estado_nuevo is null)
  ),
  constraint inv_movimientos_motivo check (
    tipo not in ('BAJA', 'PERDIDA', 'AJUSTE') or btrim(coalesce(motivo, '')) <> ''
  )
);

-- Historial de un equipo o de un artículo (ficha), y el historial global por fecha.
create index inv_movimientos_equipo   on public.inv_movimientos (equipo_id, created_at desc);
create index inv_movimientos_articulo on public.inv_movimientos (articulo_id, created_at desc);
create index inv_movimientos_fecha    on public.inv_movimientos (created_at desc);
create index inv_movimientos_origen   on public.inv_movimientos (origen_id);
create index inv_movimientos_destino  on public.inv_movimientos (destino_id);

comment on table public.inv_movimientos is
  'Historial inmutable de cambios en equipos y stock. Solo se inserta desde las funciones del servidor.';
comment on column public.inv_movimientos.cantidad is
  'Positiva; en AJUSTE es la diferencia con signo. En la unidad de medida del artículo.';

-- ---------------------------------------------------------------------
-- 2. Inmutabilidad
--    Modificar: nunca. Vaciar con truncate: nunca.
--    Borrar: solo si se cumplen las dos cosas a la vez:
--      - el reseteo está en curso (inv.reseteo = 'on', que pone inv_resetear_datos), y
--      - inv_config.entorno = 'desarrollo'.
--    La habilitación sola no alcanza: cualquiera con acceso al SQL puede
--    ponerla, así que en producción el historial no se borra nunca.
-- ---------------------------------------------------------------------
create function public.inv_movimientos_inmutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE'
     and current_setting('inv.reseteo', true) = 'on'
     and exists (select 1 from public.inv_config c where c.entorno = 'desarrollo') then
    return old;
  end if;
  raise exception 'El historial de movimientos no se puede modificar ni borrar (operación %).', tg_op;
end;
$$;

revoke execute on function public.inv_movimientos_inmutable() from public, anon, authenticated;

create trigger inv_movimientos_inmutable
  before update or delete on public.inv_movimientos
  for each row execute function public.inv_movimientos_inmutable();

create trigger inv_movimientos_sin_truncate
  before truncate on public.inv_movimientos
  for each statement execute function public.inv_movimientos_inmutable();

-- ---------------------------------------------------------------------
-- 3. Reseteo de datos: ahora también vacía el historial
--    Mismo comportamiento que en la 04, más el borrado de movimientos
--    (primero, porque apuntan a equipos y artículos).
-- ---------------------------------------------------------------------
create or replace function public.inv_resetear_datos(p_confirmacion text)
returns table (tabla text, filas_borradas bigint)
language plpgsql
set search_path = ''
as $$
declare
  v_entorno text;
  n bigint;
begin
  select c.entorno into v_entorno from public.inv_config c;
  if v_entorno is distinct from 'desarrollo' then
    raise exception 'Reseteo bloqueado: el entorno es "%". Solo se permite en desarrollo.',
      coalesce(v_entorno, 'sin configurar');
  end if;
  if p_confirmacion is distinct from 'BORRAR TODO' then
    raise exception 'Para resetear hay que pasar exactamente el texto: BORRAR TODO';
  end if;

  -- Habilita el borrado de contadores y movimientos solo dentro de esta transacción.
  perform set_config('inv.reseteo', 'on', true);

  delete from public.inv_movimientos; get diagnostics n = row_count; tabla := 'inv_movimientos'; filas_borradas := n; return next;
  delete from public.inv_stock;       get diagnostics n = row_count; tabla := 'inv_stock';       filas_borradas := n; return next;
  delete from public.inv_equipos;     get diagnostics n = row_count; tabla := 'inv_equipos';     filas_borradas := n; return next;
  delete from public.inv_alias;       get diagnostics n = row_count; tabla := 'inv_alias';       filas_borradas := n; return next;
  delete from public.inv_catalogo;    get diagnostics n = row_count; tabla := 'inv_catalogo';    filas_borradas := n; return next;
  delete from public.inv_subtipos;    get diagnostics n = row_count; tabla := 'inv_subtipos';    filas_borradas := n; return next;
  delete from public.inv_familias;    get diagnostics n = row_count; tabla := 'inv_familias';    filas_borradas := n; return next;
  delete from public.inv_lugares;     get diagnostics n = row_count; tabla := 'inv_lugares';     filas_borradas := n; return next;
  delete from public.inv_contadores;  get diagnostics n = row_count; tabla := 'inv_contadores';  filas_borradas := n; return next;

  perform set_config('inv.reseteo', 'off', true);
end;
$$;

comment on function public.inv_resetear_datos(text) is
  'Borra los datos cargados y el historial, y reinicia contadores. Solo con inv_config.entorno = desarrollo.';

-- Igual que en la 04: nadie lo puede llamar por la API, solo el SQL Editor (rol postgres).
revoke execute on function public.inv_resetear_datos(text)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. Seguridad
-- ---------------------------------------------------------------------
alter table public.inv_movimientos enable row level security;

revoke all on table public.inv_movimientos from public, anon, authenticated;

-- Solo lectura para usuarios con perfil. Las funciones del servidor insertan.
grant select on table public.inv_movimientos to authenticated;

create policy inv_movimientos_ver on public.inv_movimientos
  for select to authenticated using ((select public.inv_puede_ver()));

commit;
