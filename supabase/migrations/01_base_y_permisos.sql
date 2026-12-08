-- =====================================================================
-- 01 · Base y permisos
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- Qué crea:
--   1. inv_set_updated_at(): función de trigger que mantiene updated_at.
--   2. inv_perfiles: un perfil por usuario, con la misma forma que user_roles
--      de la plataforma (rol, modulos[], alcance).
--   3. inv_es_admin(), inv_puede_ver(), inv_puede_operar(): las funciones en
--      las que se apoyan todas las políticas de seguridad (RLS) del módulo.
--
-- Criterio de permisos: el inventario es centralizado, así que los permisos
-- dependen solo del rol y valen para todas las ubicaciones.
--   consulta  → solo ve
--   receptor  → ve y confirma remitos (llega con la migración 09)
--   operador  → opera, y además puede todo lo del receptor
--   admin     → todo
--
-- Seguridad: en este proyecto la API no da acceso automático a las tablas
-- nuevas. Por eso acá se dan los permisos a mano: solo `authenticated`, nunca
-- `anon`. A las funciones se les quita el permiso por defecto de PUBLIC.
-- Los perfiles se cargan desde el panel de Supabase (SQL Editor); la app no
-- puede crear ni modificar perfiles.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Trigger genérico para updated_at (lo usan todas las tablas inv_)
-- ---------------------------------------------------------------------
create function public.inv_set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

comment on function public.inv_set_updated_at() is
  'Actualiza updated_at en cada UPDATE. Uso interno de los triggers.';

-- Es solo para triggers: nadie la llama directamente.
revoke execute on function public.inv_set_updated_at() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. Perfiles de usuario
-- ---------------------------------------------------------------------
create table public.inv_perfiles (
  id          uuid primary key default gen_random_uuid(),
  empresa     text not null default 'cleansea'
              check (empresa in ('cleansea', 'pl')),
  -- Usuario de Supabase Auth. Si se borra la cuenta, se borra su perfil.
  user_id     uuid not null unique
              references auth.users (id) on delete cascade,
  nombre      text not null check (length(trim(nombre)) > 0),
  rol         text not null default 'consulta'
              check (rol in ('consulta', 'receptor', 'operador', 'admin')),
  -- Misma forma que user_roles de la plataforma.
  modulos     text[] not null default array['inventario'],
  -- Solo para mantener la forma de user_roles: hoy los permisos no dependen
  -- de la ubicación, así que siempre vale 'todas'.
  alcance     text not null default 'todas',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  creado_por  uuid default auth.uid()
              references auth.users (id) on delete set null
);

comment on table public.inv_perfiles is
  'Perfil de cada usuario del inventario: rol y datos con la forma de user_roles.';

create trigger inv_perfiles_updated_at
  before update on public.inv_perfiles
  for each row execute function public.inv_set_updated_at();

-- ---------------------------------------------------------------------
-- 3. Funciones de permisos
--    SECURITY DEFINER: leen inv_perfiles sin pasar por su RLS (si no, la
--    política de inv_perfiles se llamaría a sí misma). search_path vacío y
--    nombres completos para que no se puedan engañar con otros esquemas.
-- ---------------------------------------------------------------------

-- ¿El usuario actual es admin?
create function public.inv_es_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.inv_perfiles
    where user_id = auth.uid() and rol = 'admin'
  );
$$;

-- ¿El usuario actual puede ver el inventario? (cualquiera con perfil)
create function public.inv_puede_ver()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.inv_perfiles
    where user_id = auth.uid()
  );
$$;

-- ¿El usuario actual puede operar? (operador o admin)
create function public.inv_puede_operar()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.inv_perfiles
    where user_id = auth.uid() and rol in ('operador', 'admin')
  );
$$;

comment on function public.inv_es_admin()     is 'true si el usuario actual tiene rol admin.';
comment on function public.inv_puede_ver()    is 'true si el usuario actual tiene perfil de inventario.';
comment on function public.inv_puede_operar() is 'true si el usuario actual es operador o admin.';

-- Permisos de las funciones: fuera PUBLIC y anon; solo usuarios logueados.
revoke execute on function public.inv_es_admin()     from public, anon;
revoke execute on function public.inv_puede_ver()    from public, anon;
revoke execute on function public.inv_puede_operar() from public, anon;
grant  execute on function public.inv_es_admin()     to authenticated;
grant  execute on function public.inv_puede_ver()    to authenticated;
grant  execute on function public.inv_puede_operar() to authenticated;

-- ---------------------------------------------------------------------
-- 4. Seguridad de inv_perfiles
--    Lectura: cada uno ve su perfil; el admin ve todos.
--    Escritura: ninguna desde la app (no hay grants de insert/update/delete).
-- ---------------------------------------------------------------------
alter table public.inv_perfiles enable row level security;

revoke all on table public.inv_perfiles from public, anon, authenticated;
grant  select on table public.inv_perfiles to authenticated;

create policy inv_perfiles_ver
  on public.inv_perfiles
  for select
  to authenticated
  using (user_id = (select auth.uid()) or (select public.inv_es_admin()));

commit;
