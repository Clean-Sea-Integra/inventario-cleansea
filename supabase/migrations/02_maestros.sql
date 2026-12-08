-- =====================================================================
-- 02 · Datos maestros
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- Qué crea (todas editables desde /admin):
--   inv_ubicaciones  bases (y a futuro barcos). Se cargan las 7 bases.
--   inv_lugares      lugar dentro de una ubicación (depósito, contenedor…).
--   inv_familias     familias de equipos, con prefijo de 3 letras para el código.
--   inv_subtipos     subtipos de cada familia.
--   inv_catalogo     artículo estándar: cada cosa tiene un nombre único.
--   inv_alias        otros nombres de un artículo (buscador e importación).
--
-- Criterios:
--   - Nombres únicos sin importar mayúsculas ni espacios de más.
--   - Cada hija tiene la misma `empresa` que su madre (lo controla la base).
--   - No se borra lo que está en uso: se desactiva (activo = false).
--   - "En tránsito" no es una ubicación: lo pone el remito.
--
-- Seguridad: cualquier usuario con perfil puede LEER. Nadie escribe desde la
-- app (sin grants de insert/update/delete); anon no tiene acceso.
-- Depende de 01_base_y_permisos.sql (inv_set_updated_at, inv_puede_ver).
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Ubicaciones
-- ---------------------------------------------------------------------
create table public.inv_ubicaciones (
  id          uuid primary key default gen_random_uuid(),
  empresa     text not null default 'cleansea'
              check (empresa in ('cleansea', 'pl')),
  -- Código corto, también usado en el número de remito (CS-<CODIGO>-NNN).
  codigo      text not null check (codigo ~ '^[A-Z0-9]{2,6}$'),
  nombre      text not null check (btrim(nombre) <> ''),
  tipo        text not null default 'base'
              check (tipo in ('base', 'barco')),
  activo      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  creado_por  uuid default auth.uid()
              references auth.users (id) on delete set null,
  unique (empresa, codigo),
  unique (id, empresa)  -- para que las hijas tengan la misma empresa
);

create unique index inv_ubicaciones_nombre_unico
  on public.inv_ubicaciones (empresa, lower(regexp_replace(btrim(nombre), '\s+', ' ', 'g')));

comment on table public.inv_ubicaciones is
  'Bases (y a futuro barcos) donde hay equipos y stock.';

-- ---------------------------------------------------------------------
-- 2. Lugares dentro de una ubicación (opcional para equipos y stock)
-- ---------------------------------------------------------------------
create table public.inv_lugares (
  id            uuid primary key default gen_random_uuid(),
  empresa       text not null default 'cleansea'
                check (empresa in ('cleansea', 'pl')),
  ubicacion_id  uuid not null,
  nombre        text not null check (btrim(nombre) <> ''),
  activo        boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  creado_por    uuid default auth.uid()
                references auth.users (id) on delete set null,
  foreign key (ubicacion_id, empresa)
    references public.inv_ubicaciones (id, empresa) on delete restrict
);

-- Nombre único dentro de cada ubicación.
create unique index inv_lugares_nombre_unico
  on public.inv_lugares (ubicacion_id, lower(regexp_replace(btrim(nombre), '\s+', ' ', 'g')));

comment on table public.inv_lugares is
  'Lugar dentro de una ubicación: depósito, contenedor, estante.';

-- ---------------------------------------------------------------------
-- 3. Familias
-- ---------------------------------------------------------------------
create table public.inv_familias (
  id          uuid primary key default gen_random_uuid(),
  empresa     text not null default 'cleansea'
              check (empresa in ('cleansea', 'pl')),
  nombre      text not null check (btrim(nombre) <> ''),
  -- Prefijo del código de equipo CS-XXX-NNNN: exactamente 3 mayúsculas.
  prefijo     text not null check (prefijo ~ '^[A-Z]{3}$'),
  activo      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  creado_por  uuid default auth.uid()
              references auth.users (id) on delete set null,
  unique (empresa, prefijo),
  unique (id, empresa)
);

create unique index inv_familias_nombre_unico
  on public.inv_familias (empresa, lower(regexp_replace(btrim(nombre), '\s+', ' ', 'g')));

comment on table public.inv_familias is
  'Familias de artículos. El prefijo se usa en el código de equipo.';

-- ---------------------------------------------------------------------
-- 4. Subtipos (por familia)
-- ---------------------------------------------------------------------
create table public.inv_subtipos (
  id          uuid primary key default gen_random_uuid(),
  empresa     text not null default 'cleansea'
              check (empresa in ('cleansea', 'pl')),
  familia_id  uuid not null,
  nombre      text not null check (btrim(nombre) <> ''),
  activo      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  creado_por  uuid default auth.uid()
              references auth.users (id) on delete set null,
  foreign key (familia_id, empresa)
    references public.inv_familias (id, empresa) on delete restrict,
  unique (id, familia_id)  -- para controlar que el subtipo sea de la familia del artículo
);

create unique index inv_subtipos_nombre_unico
  on public.inv_subtipos (familia_id, lower(regexp_replace(btrim(nombre), '\s+', ' ', 'g')));

comment on table public.inv_subtipos is 'Subtipos de cada familia.';

-- ---------------------------------------------------------------------
-- 5. Catálogo: el artículo estándar
-- ---------------------------------------------------------------------
create table public.inv_catalogo (
  id                    uuid primary key default gen_random_uuid(),
  empresa               text not null default 'cleansea'
                        check (empresa in ('cleansea', 'pl')),
  nombre                text not null check (btrim(nombre) <> ''),
  familia_id            uuid not null,
  subtipo_id            uuid,
  fabricante            text,
  modelo                text,
  capacidad             text,
  unidad_medida         text not null default 'u'
                        check (unidad_medida in ('u', 'm', 'l', 'kg')),
  -- unidad: cada equipo con su código; cantidad: stock por número.
  control               text not null
                        check (control in ('unidad', 'cantidad')),
  lleva_mantenimiento   boolean not null default false,
  frecuencia_mant_dias  integer check (frecuencia_mant_dias > 0),
  activo                boolean not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  creado_por            uuid default auth.uid()
                        references auth.users (id) on delete set null,
  -- Frecuencia obligatoria si lleva mantenimiento, y vacía si no.
  constraint inv_catalogo_frecuencia_mant
    check (lleva_mantenimiento = (frecuencia_mant_dias is not null)),
  foreign key (familia_id, empresa)
    references public.inv_familias (id, empresa) on delete restrict,
  -- Si tiene subtipo, tiene que ser de la misma familia.
  foreign key (subtipo_id, familia_id)
    references public.inv_subtipos (id, familia_id) on delete restrict,
  unique (id, empresa)
);

create unique index inv_catalogo_nombre_unico
  on public.inv_catalogo (empresa, lower(regexp_replace(btrim(nombre), '\s+', ' ', 'g')));
create index inv_catalogo_familia on public.inv_catalogo (familia_id);
create index inv_catalogo_subtipo on public.inv_catalogo (subtipo_id);

comment on table public.inv_catalogo is
  'Artículo estándar. Todo equipo o stock apunta a un artículo de acá.';

-- ---------------------------------------------------------------------
-- 6. Alias: otros nombres de un artículo
-- ---------------------------------------------------------------------
create table public.inv_alias (
  id           uuid primary key default gen_random_uuid(),
  empresa      text not null default 'cleansea'
               check (empresa in ('cleansea', 'pl')),
  articulo_id  uuid not null,
  alias        text not null check (btrim(alias) <> ''),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  creado_por   uuid default auth.uid()
               references auth.users (id) on delete set null,
  foreign key (articulo_id, empresa)
    references public.inv_catalogo (id, empresa) on delete restrict
);

-- Un mismo alias no puede apuntar a dos artículos.
create unique index inv_alias_unico
  on public.inv_alias (empresa, lower(regexp_replace(btrim(alias), '\s+', ' ', 'g')));
create index inv_alias_articulo on public.inv_alias (articulo_id);

comment on table public.inv_alias is
  'Otros nombres de un artículo, para el buscador y la importación.';

-- ---------------------------------------------------------------------
-- 7. updated_at automático
-- ---------------------------------------------------------------------
create trigger inv_ubicaciones_updated_at before update on public.inv_ubicaciones
  for each row execute function public.inv_set_updated_at();
create trigger inv_lugares_updated_at before update on public.inv_lugares
  for each row execute function public.inv_set_updated_at();
create trigger inv_familias_updated_at before update on public.inv_familias
  for each row execute function public.inv_set_updated_at();
create trigger inv_subtipos_updated_at before update on public.inv_subtipos
  for each row execute function public.inv_set_updated_at();
create trigger inv_catalogo_updated_at before update on public.inv_catalogo
  for each row execute function public.inv_set_updated_at();
create trigger inv_alias_updated_at before update on public.inv_alias
  for each row execute function public.inv_set_updated_at();

-- ---------------------------------------------------------------------
-- 8. Seguridad: solo lectura para usuarios con perfil
-- ---------------------------------------------------------------------
alter table public.inv_ubicaciones enable row level security;
alter table public.inv_lugares     enable row level security;
alter table public.inv_familias    enable row level security;
alter table public.inv_subtipos    enable row level security;
alter table public.inv_catalogo    enable row level security;
alter table public.inv_alias       enable row level security;

revoke all on table
  public.inv_ubicaciones, public.inv_lugares, public.inv_familias,
  public.inv_subtipos, public.inv_catalogo, public.inv_alias
  from public, anon, authenticated;

grant select on table
  public.inv_ubicaciones, public.inv_lugares, public.inv_familias,
  public.inv_subtipos, public.inv_catalogo, public.inv_alias
  to authenticated;

create policy inv_ubicaciones_ver on public.inv_ubicaciones
  for select to authenticated using ((select public.inv_puede_ver()));
create policy inv_lugares_ver on public.inv_lugares
  for select to authenticated using ((select public.inv_puede_ver()));
create policy inv_familias_ver on public.inv_familias
  for select to authenticated using ((select public.inv_puede_ver()));
create policy inv_subtipos_ver on public.inv_subtipos
  for select to authenticated using ((select public.inv_puede_ver()));
create policy inv_catalogo_ver on public.inv_catalogo
  for select to authenticated using ((select public.inv_puede_ver()));
create policy inv_alias_ver on public.inv_alias
  for select to authenticated using ((select public.inv_puede_ver()));

-- ---------------------------------------------------------------------
-- 9. Datos iniciales: las 7 bases del módulo anterior.
--    La migración 03 las reemplaza por la lista definitiva.
-- ---------------------------------------------------------------------
insert into public.inv_ubicaciones (codigo, nombre, tipo) values
  ('SF',  'San Fernando',   'base'),
  ('BA',  'Barranqueras',   'base'),
  ('SL',  'San Lorenzo',    'base'),
  ('BRM', 'BRM',            'base'),
  ('ZC',  'Zárate/Campana', 'base'),
  ('BB',  'Bahía Blanca',   'base'),
  ('RO',  'Rosales',        'base');

commit;
