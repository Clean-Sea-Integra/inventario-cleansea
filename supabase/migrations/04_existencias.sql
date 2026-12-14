-- =====================================================================
-- 04 · Existencias y reseteo
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- Qué crea:
--   inv_equipos         un registro por unidad, con código CS-XXX-NNNN permanente.
--   inv_stock           una línea por artículo + ubicación + lugar (control por cantidad).
--   inv_contadores      último número usado por prefijo: solo sube.
--   inv_config          entorno del proyecto (desarrollo | produccion).
--   inv_resetear_datos  borra los datos cargados; solo en desarrollo y solo desde el SQL Editor.
--
-- Criterios:
--   - Equipos solo de artículos "por unidad"; stock solo de artículos "por cantidad".
--   - La unidad de medida vive solo en inv_catalogo (el stock no la guarda).
--   - El lugar, si está, tiene que ser de la misma ubicación.
--   - El código de un equipo es su identidad: no se puede cambiar ni reutilizar.
--   - "Mantenimiento vencido" y "En tránsito" no son estados: se calculan.
--   - La columna del remito en tránsito se agrega con los remitos.
--
-- Seguridad: usuarios con perfil LEEN equipos y stock. Contadores y
-- configuración no se ven desde la app. Nadie escribe desde la app.
-- Depende de 01, 02 y 03.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Ajustes a tablas existentes (sin cambiar datos ni columnas)
--    Permiten que la base controle "lugar de la misma ubicación" y
--    "artículo con el tipo de control correcto".
-- ---------------------------------------------------------------------
alter table public.inv_lugares
  add constraint inv_lugares_id_ubicacion unique (id, ubicacion_id);

alter table public.inv_catalogo
  add constraint inv_catalogo_id_control unique (id, control);

-- ---------------------------------------------------------------------
-- 2. Equipos (control por unidad)
-- ---------------------------------------------------------------------
create table public.inv_equipos (
  id                uuid primary key default gen_random_uuid(),
  empresa           text not null default 'cleansea'
                    check (empresa in ('cleansea', 'pl')),
  -- Identidad del equipo: única, permanente, nunca se reutiliza.
  codigo            text not null unique
                    check (codigo ~ '^CS-[A-Z]{3}-[0-9]{4}$'),
  -- Código de la app vieja, solo para cruce. No es único: un lote viejo
  -- pudo separarse en varios tramos.
  codigo_anterior   text,
  articulo_id       uuid not null,
  -- Fija en 'unidad': junto con la FK de abajo, impide cargar equipos de
  -- artículos por cantidad (y pasar a "cantidad" un artículo con equipos).
  articulo_control  text not null default 'unidad'
                    check (articulo_control = 'unidad'),
  fabricante        text,
  ubicacion_id      uuid not null,
  lugar_id          uuid,
  estado            text not null default 'Disponible'
                    check (estado in ('Disponible', 'En uso', 'En reparación', 'Fuera de servicio')),
  condicion         text not null
                    check (condicion in ('Nuevo', 'Usado')),
  numero_serie      text,
  metros            numeric(10, 2) check (metros > 0),  -- barreras y mangueras
  foto_url          text,
  notas             text,
  fecha_ult_mant    date,
  fecha_prox_mant   date,
  -- Baja lógica: activo = false con fecha y motivo obligatorios.
  activo            boolean not null default true,
  fecha_baja        timestamptz,
  motivo_baja       text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  creado_por        uuid default auth.uid()
                    references auth.users (id) on delete set null,
  constraint inv_equipos_baja check (
    (activo and fecha_baja is null and motivo_baja is null)
    or (not activo and fecha_baja is not null and btrim(coalesce(motivo_baja, '')) <> '')
  ),
  foreign key (articulo_id, empresa)
    references public.inv_catalogo (id, empresa) on delete restrict,
  foreign key (articulo_id, articulo_control)
    references public.inv_catalogo (id, control) on delete restrict,
  foreign key (ubicacion_id, empresa)
    references public.inv_ubicaciones (id, empresa) on delete restrict,
  -- Si tiene lugar, tiene que ser de su ubicación.
  foreign key (lugar_id, ubicacion_id)
    references public.inv_lugares (id, ubicacion_id) on delete restrict
);

create index inv_equipos_articulo        on public.inv_equipos (articulo_id);
create index inv_equipos_ubicacion       on public.inv_equipos (ubicacion_id);
create index inv_equipos_lugar           on public.inv_equipos (lugar_id);
create index inv_equipos_codigo_anterior on public.inv_equipos (codigo_anterior);

comment on table public.inv_equipos is
  'Equipos controlados por unidad. El código CS-XXX-NNNN es su identidad permanente.';

-- El código no se puede cambiar.
create function public.inv_equipos_codigo_fijo()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.codigo is distinct from old.codigo then
    raise exception 'El código de un equipo no se puede cambiar (%).', old.codigo;
  end if;
  return new;
end;
$$;

revoke execute on function public.inv_equipos_codigo_fijo() from public, anon, authenticated;

create trigger inv_equipos_codigo_fijo
  before update on public.inv_equipos
  for each row execute function public.inv_equipos_codigo_fijo();

-- ---------------------------------------------------------------------
-- 3. Stock (control por cantidad)
-- ---------------------------------------------------------------------
create table public.inv_stock (
  id                  uuid primary key default gen_random_uuid(),
  empresa             text not null default 'cleansea'
                      check (empresa in ('cleansea', 'pl')),
  articulo_id         uuid not null,
  -- Fija en 'cantidad' (ver inv_equipos.articulo_control).
  articulo_control    text not null default 'cantidad'
                      check (articulo_control = 'cantidad'),
  ubicacion_id        uuid not null,
  lugar_id            uuid,
  -- En la unidad de medida del artículo (inv_catalogo.unidad_medida).
  cantidad            numeric(12, 2) not null default 0 check (cantidad >= 0),
  minimo              numeric(12, 2) check (minimo >= 0),
  notas               text,
  -- Códigos de la app vieja que pasaron a esta línea, solo para cruce.
  codigos_anteriores  text[] not null default '{}',
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  creado_por          uuid default auth.uid()
                      references auth.users (id) on delete set null,
  foreign key (articulo_id, empresa)
    references public.inv_catalogo (id, empresa) on delete restrict,
  foreign key (articulo_id, articulo_control)
    references public.inv_catalogo (id, control) on delete restrict,
  foreign key (ubicacion_id, empresa)
    references public.inv_ubicaciones (id, empresa) on delete restrict,
  foreign key (lugar_id, ubicacion_id)
    references public.inv_lugares (id, ubicacion_id) on delete restrict,
  -- Una sola línea por artículo + ubicación + lugar ("sin lugar" cuenta como uno).
  constraint inv_stock_linea_unica
    unique nulls not distinct (articulo_id, ubicacion_id, lugar_id)
);

create index inv_stock_ubicacion on public.inv_stock (ubicacion_id);
create index inv_stock_lugar     on public.inv_stock (lugar_id);

comment on table public.inv_stock is
  'Stock por cantidad: una línea por artículo, ubicación y lugar.';

-- ---------------------------------------------------------------------
-- 4. Contadores de códigos (solo suben)
--    Se identifican por prefijo y no por familia: el código es identidad,
--    no clasificación.
-- ---------------------------------------------------------------------
create table public.inv_contadores (
  id             uuid primary key default gen_random_uuid(),
  empresa        text not null default 'cleansea'
                 check (empresa in ('cleansea', 'pl')),
  prefijo        text not null check (prefijo ~ '^[A-Z]{3}$'),
  ultimo_numero  integer not null default 0
                 check (ultimo_numero between 0 and 9999),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  creado_por     uuid default auth.uid()
                 references auth.users (id) on delete set null,
  unique (empresa, prefijo)
);

comment on table public.inv_contadores is
  'Último número de código usado por prefijo. Solo sube (salvo el reseteo de desarrollo).';

-- No puede bajar, cambiar de prefijo ni borrarse, salvo durante el reseteo.
create function public.inv_contadores_solo_sube()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('inv.reseteo', true) = 'on' then
      return old;
    end if;
    raise exception 'Los contadores no se pueden borrar (%).', old.prefijo;
  end if;
  if current_setting('inv.reseteo', true) = 'on' then
    return new;
  end if;
  if new.prefijo is distinct from old.prefijo or new.empresa is distinct from old.empresa then
    raise exception 'El prefijo de un contador no se puede cambiar (%).', old.prefijo;
  end if;
  if new.ultimo_numero < old.ultimo_numero then
    raise exception 'El contador % no puede bajar (de % a %).',
      old.prefijo, old.ultimo_numero, new.ultimo_numero;
  end if;
  return new;
end;
$$;

revoke execute on function public.inv_contadores_solo_sube() from public, anon, authenticated;

create trigger inv_contadores_solo_sube
  before update or delete on public.inv_contadores
  for each row execute function public.inv_contadores_solo_sube();

-- ---------------------------------------------------------------------
-- 5. Configuración del proyecto (una sola fila)
--    Excepción a las columnas de siempre: es configuración del sistema,
--    no un dato del inventario.
--    Arranca en 'produccion': si nadie la cambia, el reseteo queda bloqueado.
-- ---------------------------------------------------------------------
create table public.inv_config (
  id          boolean primary key default true check (id),  -- fuerza una sola fila
  entorno     text not null default 'produccion'
              check (entorno in ('desarrollo', 'produccion')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

insert into public.inv_config default values;

comment on table public.inv_config is
  'Configuración del proyecto. entorno = desarrollo habilita el reseteo de datos.';

-- ---------------------------------------------------------------------
-- 6. Reseteo de datos (solo desarrollo, solo SQL Editor)
--    Borra todo lo que trae la carga y reinicia los contadores.
--    Conserva ubicaciones (vienen de las migraciones) y perfiles.
--    PENDIENTE: cuando exista inv_movimientos, vaciarla también acá.
-- ---------------------------------------------------------------------
create function public.inv_resetear_datos(p_confirmacion text)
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

  -- Habilita el borrado de contadores solo dentro de esta transacción.
  perform set_config('inv.reseteo', 'on', true);

  delete from public.inv_stock;      get diagnostics n = row_count; tabla := 'inv_stock';      filas_borradas := n; return next;
  delete from public.inv_equipos;    get diagnostics n = row_count; tabla := 'inv_equipos';    filas_borradas := n; return next;
  delete from public.inv_alias;      get diagnostics n = row_count; tabla := 'inv_alias';      filas_borradas := n; return next;
  delete from public.inv_catalogo;   get diagnostics n = row_count; tabla := 'inv_catalogo';   filas_borradas := n; return next;
  delete from public.inv_subtipos;   get diagnostics n = row_count; tabla := 'inv_subtipos';   filas_borradas := n; return next;
  delete from public.inv_familias;   get diagnostics n = row_count; tabla := 'inv_familias';   filas_borradas := n; return next;
  delete from public.inv_lugares;    get diagnostics n = row_count; tabla := 'inv_lugares';    filas_borradas := n; return next;
  delete from public.inv_contadores; get diagnostics n = row_count; tabla := 'inv_contadores'; filas_borradas := n; return next;

  perform set_config('inv.reseteo', 'off', true);
end;
$$;

comment on function public.inv_resetear_datos(text) is
  'Borra los datos cargados y reinicia contadores. Solo con inv_config.entorno = desarrollo.';

-- Nadie lo puede llamar por la API: solo el SQL Editor (rol postgres).
revoke execute on function public.inv_resetear_datos(text)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 7. updated_at automático
-- ---------------------------------------------------------------------
create trigger inv_equipos_updated_at before update on public.inv_equipos
  for each row execute function public.inv_set_updated_at();
create trigger inv_stock_updated_at before update on public.inv_stock
  for each row execute function public.inv_set_updated_at();
create trigger inv_contadores_updated_at before update on public.inv_contadores
  for each row execute function public.inv_set_updated_at();
create trigger inv_config_updated_at before update on public.inv_config
  for each row execute function public.inv_set_updated_at();

-- ---------------------------------------------------------------------
-- 8. Seguridad
-- ---------------------------------------------------------------------
alter table public.inv_equipos    enable row level security;
alter table public.inv_stock      enable row level security;
alter table public.inv_contadores enable row level security;
alter table public.inv_config     enable row level security;

revoke all on table
  public.inv_equipos, public.inv_stock, public.inv_contadores, public.inv_config
  from public, anon, authenticated;

-- Equipos y stock: solo lectura para usuarios con perfil.
grant select on table public.inv_equipos, public.inv_stock to authenticated;

create policy inv_equipos_ver on public.inv_equipos
  for select to authenticated using ((select public.inv_puede_ver()));
create policy inv_stock_ver on public.inv_stock
  for select to authenticated using ((select public.inv_puede_ver()));

-- Contadores y configuración: sin acceso desde la app (sin grants ni políticas).

commit;
