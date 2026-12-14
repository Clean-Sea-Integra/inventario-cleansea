-- =====================================================================
-- 07 · Perfiles activos y nombres para el historial
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- Qué cambia:
--   inv_perfiles.activo      un perfil inactivo no entra ni ve nada.
--   inv_es_admin, inv_puede_ver, inv_puede_operar
--                            se reemplazan para exigir perfil activo. Todas las
--                            políticas RLS y las operaciones (06) se apoyan en
--                            ellas, así que lo respetan sin tocarlas.
--   inv_perfiles_ver         cada uno ve su perfil solo si está activo; el admin
--                            (activo) sigue viendo todos. Con el perfil inactivo
--                            la app no lo encuentra y muestra "Sin acceso".
--   inv_nombres_perfiles()   devuelve solo id (el del usuario) y nombre de TODOS
--                            los perfiles, activos o no, para mostrar quién hizo
--                            cada movimiento. Nada de rol ni otros datos.
--
-- Criterios:
--   - Desactivar es la forma de sacarle el acceso a alguien: su nombre se sigue
--     viendo en el historial. Un perfil borrado a mano ya no tiene nombre
--     (la app muestra "Usuario sin perfil").
--   - Los perfiles que ya existen quedan activos.
--
-- Seguridad: la función de nombres solo devuelve datos a quien tiene perfil
-- activo; anon no la puede ejecutar. La tabla de perfiles sigue sin escritura
-- desde la app.
-- Depende de 01.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Perfil activo / inactivo
-- ---------------------------------------------------------------------
alter table public.inv_perfiles
  add column activo boolean not null default true;

comment on column public.inv_perfiles.activo is
  'false: sin acceso al inventario. Su nombre se sigue mostrando en el historial.';

-- ---------------------------------------------------------------------
-- 2. Funciones de permisos: ahora exigen perfil activo
--    Misma firma que en la 01: create or replace conserva los permisos
--    (solo authenticated las ejecuta).
-- ---------------------------------------------------------------------
create or replace function public.inv_es_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.inv_perfiles
    where user_id = auth.uid() and activo and rol = 'admin'
  );
$$;

create or replace function public.inv_puede_ver()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.inv_perfiles
    where user_id = auth.uid() and activo
  );
$$;

create or replace function public.inv_puede_operar()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.inv_perfiles
    where user_id = auth.uid() and activo and rol in ('operador', 'admin')
  );
$$;

comment on function public.inv_es_admin()     is 'true si el usuario actual tiene perfil activo con rol admin.';
comment on function public.inv_puede_ver()    is 'true si el usuario actual tiene perfil de inventario activo.';
comment on function public.inv_puede_operar() is 'true si el usuario actual tiene perfil activo de operador o admin.';

-- ---------------------------------------------------------------------
-- 3. Lectura de inv_perfiles
--    Cada uno ve su perfil solo si está activo; el admin activo ve todos.
-- ---------------------------------------------------------------------
alter policy inv_perfiles_ver on public.inv_perfiles
  using ((user_id = (select auth.uid()) and activo) or (select public.inv_es_admin()));

-- ---------------------------------------------------------------------
-- 4. Nombres para el historial
--    id es el user_id: el mismo que guarda inv_movimientos.creado_por.
--    Incluye perfiles inactivos. Si quien llama no tiene perfil activo,
--    no devuelve nada.
-- ---------------------------------------------------------------------
create function public.inv_nombres_perfiles()
returns table (id uuid, nombre text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.user_id, p.nombre
    from public.inv_perfiles p
   where public.inv_puede_ver()
   order by p.nombre;
$$;

comment on function public.inv_nombres_perfiles() is
  'id (user_id) y nombre de todos los perfiles, activos o no, para el historial. Solo para perfiles activos.';

revoke execute on function public.inv_nombres_perfiles() from public, anon;
grant  execute on function public.inv_nombres_perfiles() to authenticated;

commit;
