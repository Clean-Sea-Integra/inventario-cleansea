-- =====================================================================
-- 16 · Acceso con los módulos de Integra
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- El inventario puede vivir en dos lugares:
--   base propia         no existe public.user_roles. Todo sigue como hasta ahora: entra
--                       quien tiene un perfil activo en inv_perfiles, con el rol del perfil.
--   base de Integra     existe public.user_roles. Además del perfil hace falta la llave de
--                       la plataforma: ser admin de Integra o tener 'inventario' en `modulos`
--                       (la misma regla que academy_puede()).
--
-- En la base de Integra:
--   llave               perfil en el inventario    entra como
--   ninguna             cualquiera                 no entra
--   módulo o admin      activo                     el rol del perfil
--   módulo o admin      inactivo                   no entra
--   módulo              sin perfil                 no entra hasta que un admin del inventario
--                                                  le dé un rol
--   admin de Integra    sin perfil                 consulta (solo lectura)
--
-- Qué crea:
--   inv_acceso_integra(cuenta)   qué llave tiene la cuenta (interna).
--   inv_rol_efectivo(cuenta)     con qué rol entra, o null si no entra (interna). Es el único
--                                lugar donde se decide quién entra.
--   inv_mi_perfil()              nombre y rol de quien llama, para la app.
-- Qué cambia:
--   inv_es_admin, inv_puede_ver, inv_puede_operar, inv_puede_recibir
--                                se apoyan en inv_rol_efectivo. Todas las políticas RLS y las
--                                operaciones usan estas cuatro, así que no se tocan.
--   inv_perfiles_ver             sin acceso, tampoco se ve el perfil propio.
--   inv_admin_usuarios           muestra solo las cuentas con la llave, no todas las de Integra.
--   inv_admin_perfil_guardar     no le da perfil a una cuenta sin la llave.
--
-- Seguridad: user_roles es de la plataforma. Acá solo se lee; no se crea ni se modifica.
-- Los cambios se respetan en el momento: si se saca el módulo, la cuenta deja de entrar.
-- Las funciones van completas. create or replace conserva los permisos que ya tenían.
-- Depende de 01 a 15.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. La llave de la plataforma
--    'sin_integra': la base es propia y no hace falta llave.
--    'admin' o 'modulo': la llave que tiene. null: no tiene ninguna.
-- ---------------------------------------------------------------------
create function public.inv_acceso_integra(p_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admin   boolean;
  v_modulo  boolean;
begin
  if to_regclass('public.user_roles') is null then
    return 'sin_integra';
  end if;
  -- bool_or: una fila por usuario es lo esperado, pero si hubiera más, se miran todas.
  select bool_or(r.rol = 'admin'), bool_or('inventario' = any (r.modulos))
    into v_admin, v_modulo
    from public.user_roles r
   where r.user_id = p_user_id;
  return case when v_admin then 'admin' when v_modulo then 'modulo' end;
end;
$$;

comment on function public.inv_acceso_integra(uuid) is
  'Llave de una cuenta en la plataforma: admin, modulo, sin_integra (base propia) o null (ninguna). Interna.';

-- ---------------------------------------------------------------------
-- 2. Con qué rol entra una cuenta
-- ---------------------------------------------------------------------
create function public.inv_rol_efectivo(p_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_llave   text := public.inv_acceso_integra(p_user_id);
  v_rol     text;
  v_activo  boolean;
begin
  if v_llave is null then
    return null;
  end if;
  select p.rol, p.activo into v_rol, v_activo
    from public.inv_perfiles p
   where p.user_id = p_user_id;
  if found then
    return case when v_activo then v_rol end;
  end if;
  -- Sin perfil: el admin de Integra mira; el resto espera a que le den un rol.
  return case when v_llave = 'admin' then 'consulta' end;
end;
$$;

comment on function public.inv_rol_efectivo(uuid) is
  'Rol con el que entra una cuenta al inventario, o null si no entra. Interna.';

-- ---------------------------------------------------------------------
-- 3. Funciones de permisos: misma firma, apoyadas en inv_rol_efectivo
--    Siempre true o false, nunca null: "if not inv_es_admin()" con null no frenaría.
-- ---------------------------------------------------------------------
create or replace function public.inv_es_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.inv_rol_efectivo(auth.uid()) = 'admin', false);
$$;

create or replace function public.inv_puede_ver()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.inv_rol_efectivo(auth.uid()) is not null;
$$;

create or replace function public.inv_puede_operar()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.inv_rol_efectivo(auth.uid()) in ('operador', 'admin'), false);
$$;

create or replace function public.inv_puede_recibir()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.inv_rol_efectivo(auth.uid()) in ('receptor', 'operador', 'admin'), false);
$$;

comment on function public.inv_es_admin()      is 'true si el usuario actual entra al inventario como admin.';
comment on function public.inv_puede_ver()     is 'true si el usuario actual entra al inventario, con cualquier rol.';
comment on function public.inv_puede_operar()  is 'true si el usuario actual entra como operador o admin.';
comment on function public.inv_puede_recibir() is 'true si el usuario actual entra como receptor, operador o admin.';

-- ---------------------------------------------------------------------
-- 4. Lectura de inv_perfiles: el propio, solo si entra; el admin, todos
-- ---------------------------------------------------------------------
alter policy inv_perfiles_ver on public.inv_perfiles
  using ((user_id = (select auth.uid()) and (select public.inv_puede_ver()))
         or (select public.inv_es_admin()));

-- ---------------------------------------------------------------------
-- 5. Quién soy, para la app
--    Una fila con nombre y rol, o ninguna si no entra. Hace falta porque un admin de
--    Integra sin perfil entra y no tiene fila en inv_perfiles: se muestra su mail.
-- ---------------------------------------------------------------------
create function public.inv_mi_perfil()
returns table (nombre text, rol text)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(p.nombre, c.email::text, 'Sin nombre'), e.rol
    from (select auth.uid() as id, public.inv_rol_efectivo(auth.uid()) as rol) e
    left join public.inv_perfiles p on p.user_id = e.id
    left join auth.users c on c.id = e.id
   where e.rol is not null;
$$;

comment on function public.inv_mi_perfil() is
  'Nombre y rol del usuario actual en el inventario. Sin filas si no tiene acceso.';

-- ---------------------------------------------------------------------
-- 6. Usuarios en /admin
-- ---------------------------------------------------------------------

-- Cambia: solo las cuentas con la llave de Integra (en la base propia, todas). Un admin de
-- Integra sin perfil sale con tiene_perfil = false y rol 'consulta', que es como entra.
create or replace function public.inv_admin_usuarios()
returns table (
  user_id          uuid,
  email            text,
  cuenta_creada    timestamptz,
  tiene_perfil     boolean,
  nombre           text,
  rol              text,
  activo           boolean,
  actualizado_por  uuid,
  actualizado_en   timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.inv_es_admin() then
    raise exception 'Solo un admin puede hacer esto.' using errcode = '42501';
  end if;
  return query
    select c.id, c.email::text, c.created_at, p.id is not null,
           p.nombre, coalesce(p.rol, public.inv_rol_efectivo(c.id)), p.activo,
           p.actualizado_por, p.actualizado_en
      from auth.users c
      left join public.inv_perfiles p on p.user_id = c.id
     where public.inv_acceso_integra(c.id) is not null
     order by (p.id is not null), p.activo desc, p.nombre, c.email;
end;
$$;

-- Cambia: en un alta, la cuenta tiene que tener la llave.
create or replace function public.inv_admin_perfil_guardar(p_user_id uuid, p_cambios jsonb)
returns public.inv_perfiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actual  public.inv_perfiles;
  v_nuevo   public.inv_perfiles;
  v_existe  boolean;
begin
  perform public.inv_admin_preparar(p_cambios, array['nombre', 'rol', 'activo']);

  select * into v_actual from public.inv_perfiles p where p.user_id = p_user_id for update;
  v_existe := found;
  if not v_existe and not exists (select 1 from auth.users c where c.id = p_user_id) then
    raise exception 'La cuenta no existe. Primero hay que crearla en Supabase.';
  end if;
  if not v_existe and public.inv_acceso_integra(p_user_id) is null then
    raise exception 'Esa cuenta no tiene el módulo Inventario en Integra: primero hay que dárselo ahí.';
  end if;

  v_nuevo := jsonb_populate_record(v_actual, p_cambios);
  v_nuevo.nombre := public.inv_admin_texto(v_nuevo.nombre);
  if v_nuevo.nombre is null then
    raise exception 'Falta el nombre.';
  end if;
  if v_nuevo.rol is null or v_nuevo.rol not in ('consulta', 'receptor', 'operador', 'admin') then
    raise exception 'Rol no válido: %. Opciones: consulta, receptor, operador, admin.', coalesce(v_nuevo.rol, 'vacío');
  end if;

  if not v_existe then
    insert into public.inv_perfiles (user_id, nombre, rol, activo, actualizado_por, actualizado_en)
    values (p_user_id, v_nuevo.nombre, v_nuevo.rol, coalesce(v_nuevo.activo, true), auth.uid(), now())
    returning * into v_nuevo;
    return v_nuevo;
  end if;

  if v_nuevo is not distinct from v_actual then
    raise exception 'No hay cambios para guardar.';
  end if;
  update public.inv_perfiles p
     set nombre = v_nuevo.nombre, rol = v_nuevo.rol, activo = v_nuevo.activo,
         actualizado_por = auth.uid(), actualizado_en = now()
   where p.id = v_actual.id
  returning * into v_nuevo;
  return v_nuevo;
end;
$$;

-- ---------------------------------------------------------------------
-- 7. Permisos de las funciones nuevas
-- ---------------------------------------------------------------------
-- Internas: desde la API permitirían averiguar el acceso de otras cuentas.
revoke execute on function
  public.inv_acceso_integra(uuid),
  public.inv_rol_efectivo(uuid)
  from public, anon, authenticated;

revoke execute on function public.inv_mi_perfil() from public, anon;
grant  execute on function public.inv_mi_perfil() to authenticated;

commit;
