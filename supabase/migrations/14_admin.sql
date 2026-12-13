-- =====================================================================
-- 14 · Administración: usuarios y datos maestros
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- Qué cambia:
--   actualizado_por, actualizado_en   en inv_perfiles y en los maestros: quién hizo el último
--                                     cambio desde /admin y cuándo. Los cargan solo las
--                                     funciones de esta migración. Vacíos = nunca se cambió
--                                     desde /admin (por ejemplo, lo que vino de la importación).
--   índices *_sin_acentos             nombres y alias únicos también sin contar los acentos,
--                                     con el mismo criterio que la importación (inv_normalizar).
--   candados de inv_perfiles          siempre queda un admin activo, y un admin no se puede
--                                     desactivar ni bajar el rol a sí mismo.
--
-- Qué crea (todas solo para el rol admin):
--   inv_admin_usuarios                cuentas de Supabase Auth, con su perfil si ya lo tienen.
--   inv_admin_perfil_guardar          nombre, rol y activo de una cuenta.
--   inv_admin_ubicacion_guardar       alta y edición de una ubicación.
--   inv_admin_lugar_guardar           ídem de un lugar.
--   inv_admin_familia_guardar         ídem de una familia.
--   inv_admin_subtipo_guardar         ídem de un subtipo.
--   inv_admin_articulo_guardar        ídem de un artículo (con su frecuencia de mantenimiento).
--   inv_admin_alias_agregar, inv_admin_alias_quitar
-- Y, para /historial (lo lee cualquier perfil activo, igual que los movimientos):
--   inv_historial                     vista de inv_movimientos con los nombres resueltos.
--
-- Criterios:
--   - Las cuentas se crean en Supabase, no acá: crearlas desde la app necesita la clave
--     service_role, que no puede estar en el frontend.
--   - p_id null = alta. p_cambios lleva solo los campos que se cargan o cambian; lo que no
--     viene queda igual. Desactivar y reactivar es cambiar "activo".
--   - Nada se borra: se desactiva, aunque tenga equipos o stock (así se puede vaciar). La
--     excepción son los alias, que se quitan: son solo otro nombre del artículo.
--   - No se puede cambiar lo que le daría otro significado a lo ya registrado: el código de
--     una ubicación que ya emitió remitos, el prefijo de una familia ya usado en códigos, el
--     control de un artículo con equipos o stock, ni la unidad de uno con stock.
--   - Cambiar la frecuencia no toca las fechas de los equipos: vale desde el próximo preventivo.
--   - No dejan movimientos: el historial es de equipos y stock.
--
-- Seguridad: los candados van en inv_perfiles, que es propia del inventario, y valen también
-- para el SQL Editor. Las funciones son SECURITY DEFINER y verifican que sea admin antes de
-- hacer nada. Solo authenticated las ejecuta, nunca anon.
-- Depende de 01 a 12.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Quién hizo el último cambio y cuándo
-- ---------------------------------------------------------------------
alter table public.inv_perfiles
  add column actualizado_por uuid references auth.users (id) on delete set null,
  add column actualizado_en  timestamptz;
alter table public.inv_ubicaciones
  add column actualizado_por uuid references auth.users (id) on delete set null,
  add column actualizado_en  timestamptz;
alter table public.inv_lugares
  add column actualizado_por uuid references auth.users (id) on delete set null,
  add column actualizado_en  timestamptz;
alter table public.inv_familias
  add column actualizado_por uuid references auth.users (id) on delete set null,
  add column actualizado_en  timestamptz;
alter table public.inv_subtipos
  add column actualizado_por uuid references auth.users (id) on delete set null,
  add column actualizado_en  timestamptz;
alter table public.inv_catalogo
  add column actualizado_por uuid references auth.users (id) on delete set null,
  add column actualizado_en  timestamptz;
alter table public.inv_alias
  add column actualizado_por uuid references auth.users (id) on delete set null,
  add column actualizado_en  timestamptz;

comment on column public.inv_perfiles.actualizado_en is
  'Último cambio hecho desde /admin. updated_at, en cambio, se mueve con cualquier cambio.';
comment on column public.inv_catalogo.actualizado_en is
  'Último cambio hecho desde /admin, incluidos los de sus alias.';

-- ---------------------------------------------------------------------
-- 2. Nombres y alias únicos sin contar acentos
--    Se suman a los índices de la 02, que sí distinguen acentos.
-- ---------------------------------------------------------------------
create unique index inv_ubicaciones_nombre_sin_acentos
  on public.inv_ubicaciones (empresa, public.inv_normalizar(nombre));
create unique index inv_lugares_nombre_sin_acentos
  on public.inv_lugares (ubicacion_id, public.inv_normalizar(nombre));
create unique index inv_familias_nombre_sin_acentos
  on public.inv_familias (empresa, public.inv_normalizar(nombre));
create unique index inv_subtipos_nombre_sin_acentos
  on public.inv_subtipos (familia_id, public.inv_normalizar(nombre));
create unique index inv_catalogo_nombre_sin_acentos
  on public.inv_catalogo (empresa, public.inv_normalizar(nombre));
create unique index inv_alias_sin_acentos
  on public.inv_alias (empresa, public.inv_normalizar(alias));

-- ---------------------------------------------------------------------
-- 3. Candados de los perfiles
-- ---------------------------------------------------------------------

-- Un admin no se saca el acceso ni el rol a sí mismo, aunque haya otros admins.
-- En el SQL Editor no hay usuario logueado (auth.uid() es null): no se aplica.
create function public.inv_perfiles_no_a_si_mismo()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.user_id = auth.uid() and old.activo and old.rol = 'admin' then
    if tg_op = 'DELETE' then
      raise exception 'No podés borrar tu propio perfil: lo tiene que hacer otro admin.';
    end if;
    if not new.activo then
      raise exception 'No podés desactivarte a vos mismo: lo tiene que hacer otro admin.';
    end if;
    if new.rol <> 'admin' or new.user_id <> old.user_id then
      raise exception 'No podés sacarte el rol de admin a vos mismo: lo tiene que hacer otro admin.';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger inv_perfiles_no_a_si_mismo
  before update or delete on public.inv_perfiles
  for each row execute function public.inv_perfiles_no_a_si_mismo();

-- Siempre queda al menos un admin activo. Mira el resultado de toda la
-- operación, así que vale también para un cambio de varios perfiles a la vez.
-- El bloqueo pone en fila los cambios simultáneos: si dos admins se bajan el
-- rol entre sí, el segundo ya ve lo que hizo el primero.
create function public.inv_perfiles_queda_admin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('inv_perfiles.admin_activo', 0));
  if not exists (select 1 from public.inv_perfiles p where p.activo and p.rol = 'admin') then
    raise exception 'Tiene que quedar al menos un admin activo.';
  end if;
  return null;
end;
$$;

create trigger inv_perfiles_queda_admin
  after update or delete on public.inv_perfiles
  for each statement execute function public.inv_perfiles_queda_admin();

-- ---------------------------------------------------------------------
-- 4. Pasos comunes (internas)
-- ---------------------------------------------------------------------

-- Un texto sin espacios de más; vacío = null.
create function public.inv_admin_texto(p_texto text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(btrim(regexp_replace(replace(p_texto, chr(160), ' '), '\s+', ' ', 'g')), '');
$$;

-- Permiso y forma de los cambios. Además pone en fila a los admins, para que
-- dos altas simultáneas no pasen las dos el control de nombre repetido.
create function public.inv_admin_preparar(p_cambios jsonb, p_editables text[])
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_ajenos text[];
begin
  if not public.inv_es_admin() then
    raise exception 'Solo un admin puede hacer esto.' using errcode = '42501';
  end if;
  if p_cambios is null or jsonb_typeof(p_cambios) <> 'object' then
    raise exception 'Los cambios tienen que venir como un objeto JSON.';
  end if;
  select array_agg(k order by k) into v_ajenos
    from jsonb_object_keys(p_cambios) k
   where k <> all (p_editables);
  if v_ajenos is not null then
    raise exception 'Estos campos no se pueden cambiar acá: %', array_to_string(v_ajenos, ', ');
  end if;
  if p_cambios ? 'activo' and jsonb_typeof(p_cambios -> 'activo') <> 'boolean' then
    raise exception 'Activo tiene que ser verdadero o falso.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('inv_admin.maestros', 0));
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Usuarios
-- ---------------------------------------------------------------------

-- Todas las cuentas. Las que no tienen perfil (recién creadas en Supabase) van primero.
create function public.inv_admin_usuarios()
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
           p.nombre, p.rol, p.activo, p.actualizado_por, p.actualizado_en
      from auth.users c
      left join public.inv_perfiles p on p.user_id = c.id
     order by (p.id is not null), p.activo desc, p.nombre, c.email;
end;
$$;

-- Campos: nombre, rol, activo. Si la cuenta no tiene perfil, lo crea.
create function public.inv_admin_perfil_guardar(p_user_id uuid, p_cambios jsonb)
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
-- 6. Ubicaciones y lugares
-- ---------------------------------------------------------------------

-- Campos: codigo, nombre, tipo (base | barco), activo.
create function public.inv_admin_ubicacion_guardar(p_id uuid, p_cambios jsonb)
returns public.inv_ubicaciones
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actual  public.inv_ubicaciones;
  v_nuevo   public.inv_ubicaciones;
  v_otro    text;
begin
  perform public.inv_admin_preparar(p_cambios, array['codigo', 'nombre', 'tipo', 'activo']);

  if p_id is not null then
    select * into v_actual from public.inv_ubicaciones u where u.id = p_id for update;
    if not found then
      raise exception 'La ubicación no existe.';
    end if;
  else
    v_actual.empresa := 'cleansea';
    v_actual.tipo    := 'base';
    v_actual.activo  := true;
  end if;

  v_nuevo := jsonb_populate_record(v_actual, p_cambios);
  v_nuevo.codigo := upper(public.inv_admin_texto(v_nuevo.codigo));
  v_nuevo.nombre := public.inv_admin_texto(v_nuevo.nombre);

  if v_nuevo.codigo is null or v_nuevo.codigo !~ '^[A-Z0-9]{2,6}$' then
    raise exception 'Código no válido: "%". Son de 2 a 6 letras o números, sin espacios ni acentos.', coalesce(v_nuevo.codigo, '');
  end if;
  if v_nuevo.nombre is null then
    raise exception 'Falta el nombre de la ubicación.';
  end if;
  if v_nuevo.tipo is null or v_nuevo.tipo not in ('base', 'barco') then
    raise exception 'Tipo no válido: %. Opciones: base, barco.', coalesce(v_nuevo.tipo, 'vacío');
  end if;

  select u.nombre into v_otro from public.inv_ubicaciones u
   where u.empresa = v_nuevo.empresa and u.codigo = v_nuevo.codigo and u.id is distinct from p_id;
  if found then
    raise exception 'El código % ya es de "%".', v_nuevo.codigo, v_otro;
  end if;
  select u.nombre || case when u.activo then '' else ' (inactiva)' end into v_otro from public.inv_ubicaciones u
   where u.empresa = v_nuevo.empresa and u.id is distinct from p_id
     and public.inv_normalizar(u.nombre) = public.inv_normalizar(v_nuevo.nombre);
  if found then
    raise exception 'Ya existe la ubicación "%".', v_otro;
  end if;

  if p_id is null then
    insert into public.inv_ubicaciones (empresa, codigo, nombre, tipo, activo, actualizado_por, actualizado_en)
    values (v_nuevo.empresa, v_nuevo.codigo, v_nuevo.nombre, v_nuevo.tipo, v_nuevo.activo, auth.uid(), now())
    returning * into v_nuevo;
    return v_nuevo;
  end if;

  if v_nuevo is not distinct from v_actual then
    raise exception 'No hay cambios para guardar.';
  end if;
  -- Los números de remito llevan el código: si cambia, otra ubicación podría repetirlos.
  if v_nuevo.codigo <> v_actual.codigo
     and exists (select 1 from public.inv_remitos r where r.origen_id = p_id) then
    raise exception 'El código % no se puede cambiar: ya hay remitos con ese código.', v_actual.codigo;
  end if;
  update public.inv_ubicaciones u
     set codigo = v_nuevo.codigo, nombre = v_nuevo.nombre, tipo = v_nuevo.tipo, activo = v_nuevo.activo,
         actualizado_por = auth.uid(), actualizado_en = now()
   where u.id = p_id
  returning * into v_nuevo;
  return v_nuevo;
end;
$$;

-- Campos: ubicacion_id (solo en el alta), nombre, activo.
create function public.inv_admin_lugar_guardar(p_id uuid, p_cambios jsonb)
returns public.inv_lugares
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actual  public.inv_lugares;
  v_nuevo   public.inv_lugares;
  v_ubi     record;
  v_otro    text;
begin
  perform public.inv_admin_preparar(p_cambios,
    case when p_id is null then array['ubicacion_id', 'nombre', 'activo'] else array['nombre', 'activo'] end);

  if p_id is not null then
    select * into v_actual from public.inv_lugares l where l.id = p_id for update;
    if not found then
      raise exception 'El lugar no existe.';
    end if;
  else
    v_actual.activo := true;
  end if;

  v_nuevo := jsonb_populate_record(v_actual, p_cambios);
  v_nuevo.nombre := public.inv_admin_texto(v_nuevo.nombre);
  if v_nuevo.nombre is null then
    raise exception 'Falta el nombre del lugar.';
  end if;

  if p_id is null then
    select u.empresa, u.activo into v_ubi from public.inv_ubicaciones u where u.id = v_nuevo.ubicacion_id;
    if not found then
      raise exception 'La ubicación no existe.';
    end if;
    if not v_ubi.activo then
      raise exception 'La ubicación está inactiva: no se le pueden agregar lugares.';
    end if;
  end if;

  select l.nombre || case when l.activo then '' else ' (inactivo)' end into v_otro from public.inv_lugares l
   where l.ubicacion_id = v_nuevo.ubicacion_id and l.id is distinct from p_id
     and public.inv_normalizar(l.nombre) = public.inv_normalizar(v_nuevo.nombre);
  if found then
    raise exception 'Esa ubicación ya tiene el lugar "%".', v_otro;
  end if;

  if p_id is null then
    insert into public.inv_lugares (empresa, ubicacion_id, nombre, activo, actualizado_por, actualizado_en)
    values (v_ubi.empresa, v_nuevo.ubicacion_id, v_nuevo.nombre, v_nuevo.activo, auth.uid(), now())
    returning * into v_nuevo;
    return v_nuevo;
  end if;

  if v_nuevo is not distinct from v_actual then
    raise exception 'No hay cambios para guardar.';
  end if;
  update public.inv_lugares l
     set nombre = v_nuevo.nombre, activo = v_nuevo.activo,
         actualizado_por = auth.uid(), actualizado_en = now()
   where l.id = p_id
  returning * into v_nuevo;
  return v_nuevo;
end;
$$;

-- ---------------------------------------------------------------------
-- 7. Familias y subtipos
-- ---------------------------------------------------------------------

-- Campos: nombre, prefijo, activo.
create function public.inv_admin_familia_guardar(p_id uuid, p_cambios jsonb)
returns public.inv_familias
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actual  public.inv_familias;
  v_nuevo   public.inv_familias;
  v_otro    text;
begin
  perform public.inv_admin_preparar(p_cambios, array['nombre', 'prefijo', 'activo']);

  if p_id is not null then
    select * into v_actual from public.inv_familias f where f.id = p_id for update;
    if not found then
      raise exception 'La familia no existe.';
    end if;
  else
    v_actual.empresa := 'cleansea';
    v_actual.activo  := true;
  end if;

  v_nuevo := jsonb_populate_record(v_actual, p_cambios);
  v_nuevo.nombre  := public.inv_admin_texto(v_nuevo.nombre);
  v_nuevo.prefijo := upper(public.inv_admin_texto(v_nuevo.prefijo));
  if v_nuevo.nombre is null then
    raise exception 'Falta el nombre de la familia.';
  end if;
  if v_nuevo.prefijo is null or v_nuevo.prefijo !~ '^[A-Z]{3}$' then
    raise exception 'Prefijo no válido: "%". Son exactamente 3 letras, sin acentos ni ñ.', coalesce(v_nuevo.prefijo, '');
  end if;

  select f.nombre into v_otro from public.inv_familias f
   where f.empresa = v_nuevo.empresa and f.prefijo = v_nuevo.prefijo and f.id is distinct from p_id;
  if found then
    raise exception 'El prefijo % ya es de la familia "%".', v_nuevo.prefijo, v_otro;
  end if;
  select f.nombre || case when f.activo then '' else ' (inactiva)' end into v_otro from public.inv_familias f
   where f.empresa = v_nuevo.empresa and f.id is distinct from p_id
     and public.inv_normalizar(f.nombre) = public.inv_normalizar(v_nuevo.nombre);
  if found then
    raise exception 'Ya existe la familia "%".', v_otro;
  end if;

  if p_id is null then
    insert into public.inv_familias (empresa, nombre, prefijo, activo, actualizado_por, actualizado_en)
    values (v_nuevo.empresa, v_nuevo.nombre, v_nuevo.prefijo, v_nuevo.activo, auth.uid(), now())
    returning * into v_nuevo;
    return v_nuevo;
  end if;

  if v_nuevo is not distinct from v_actual then
    raise exception 'No hay cambios para guardar.';
  end if;
  if v_nuevo.prefijo <> v_actual.prefijo
     and exists (select 1 from public.inv_contadores c
                  where c.empresa = v_actual.empresa and c.prefijo = v_actual.prefijo and c.ultimo_numero > 0) then
    raise exception 'El prefijo % no se puede cambiar: ya hay equipos con ese código.', v_actual.prefijo;
  end if;
  update public.inv_familias f
     set nombre = v_nuevo.nombre, prefijo = v_nuevo.prefijo, activo = v_nuevo.activo,
         actualizado_por = auth.uid(), actualizado_en = now()
   where f.id = p_id
  returning * into v_nuevo;
  return v_nuevo;
end;
$$;

-- Campos: familia_id (solo en el alta), nombre, activo.
create function public.inv_admin_subtipo_guardar(p_id uuid, p_cambios jsonb)
returns public.inv_subtipos
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actual  public.inv_subtipos;
  v_nuevo   public.inv_subtipos;
  v_fam     record;
  v_otro    text;
begin
  perform public.inv_admin_preparar(p_cambios,
    case when p_id is null then array['familia_id', 'nombre', 'activo'] else array['nombre', 'activo'] end);

  if p_id is not null then
    select * into v_actual from public.inv_subtipos s where s.id = p_id for update;
    if not found then
      raise exception 'El subtipo no existe.';
    end if;
  else
    v_actual.activo := true;
  end if;

  v_nuevo := jsonb_populate_record(v_actual, p_cambios);
  v_nuevo.nombre := public.inv_admin_texto(v_nuevo.nombre);
  if v_nuevo.nombre is null then
    raise exception 'Falta el nombre del subtipo.';
  end if;

  if p_id is null then
    select f.empresa, f.activo into v_fam from public.inv_familias f where f.id = v_nuevo.familia_id;
    if not found then
      raise exception 'La familia no existe.';
    end if;
    if not v_fam.activo then
      raise exception 'La familia está inactiva: no se le pueden agregar subtipos.';
    end if;
  end if;

  select s.nombre || case when s.activo then '' else ' (inactivo)' end into v_otro from public.inv_subtipos s
   where s.familia_id = v_nuevo.familia_id and s.id is distinct from p_id
     and public.inv_normalizar(s.nombre) = public.inv_normalizar(v_nuevo.nombre);
  if found then
    raise exception 'Esa familia ya tiene el subtipo "%".', v_otro;
  end if;

  if p_id is null then
    insert into public.inv_subtipos (empresa, familia_id, nombre, activo, actualizado_por, actualizado_en)
    values (v_fam.empresa, v_nuevo.familia_id, v_nuevo.nombre, v_nuevo.activo, auth.uid(), now())
    returning * into v_nuevo;
    return v_nuevo;
  end if;

  if v_nuevo is not distinct from v_actual then
    raise exception 'No hay cambios para guardar.';
  end if;
  update public.inv_subtipos s
     set nombre = v_nuevo.nombre, activo = v_nuevo.activo,
         actualizado_por = auth.uid(), actualizado_en = now()
   where s.id = p_id
  returning * into v_nuevo;
  return v_nuevo;
end;
$$;

-- ---------------------------------------------------------------------
-- 8. Artículos del catálogo
--    Campos: nombre, familia_id, subtipo_id, fabricante, modelo, capacidad,
--    unidad_medida, control, lleva_mantenimiento, frecuencia_mant_dias, activo.
--    Sacar "lleva mantenimiento" vacía la frecuencia.
-- ---------------------------------------------------------------------
create function public.inv_admin_articulo_guardar(p_id uuid, p_cambios jsonb)
returns public.inv_catalogo
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actual  public.inv_catalogo;
  v_nuevo   public.inv_catalogo;
  v_fam     record;
  v_sub     record;
  v_otro    text;
begin
  perform public.inv_admin_preparar(p_cambios, array[
    'nombre', 'familia_id', 'subtipo_id', 'fabricante', 'modelo', 'capacidad', 'unidad_medida',
    'control', 'lleva_mantenimiento', 'frecuencia_mant_dias', 'activo']);

  if p_id is not null then
    select * into v_actual from public.inv_catalogo a where a.id = p_id for update;
    if not found then
      raise exception 'El artículo no existe.';
    end if;
  else
    v_actual.empresa             := 'cleansea';
    v_actual.lleva_mantenimiento := false;
    v_actual.activo              := true;
  end if;

  if jsonb_typeof(p_cambios -> 'frecuencia_mant_dias') <> 'null'
     and (p_cambios ->> 'frecuencia_mant_dias' !~ '^\d{1,5}$' or (p_cambios ->> 'frecuencia_mant_dias')::integer = 0) then
    raise exception 'Frecuencia no válida: "%". Es un número entero de días, mayor que cero.', p_cambios ->> 'frecuencia_mant_dias';
  end if;

  v_nuevo := jsonb_populate_record(v_actual, p_cambios);
  v_nuevo.nombre     := public.inv_admin_texto(v_nuevo.nombre);
  v_nuevo.fabricante := public.inv_admin_texto(v_nuevo.fabricante);
  v_nuevo.modelo     := public.inv_admin_texto(v_nuevo.modelo);
  v_nuevo.capacidad  := public.inv_admin_texto(v_nuevo.capacidad);

  if v_nuevo.nombre is null then
    raise exception 'Falta el nombre del artículo.';
  end if;
  if v_nuevo.control is null or v_nuevo.control not in ('unidad', 'cantidad') then
    raise exception 'Control no válido: %. Opciones: unidad, cantidad.', coalesce(v_nuevo.control, 'vacío');
  end if;
  if v_nuevo.unidad_medida is null and v_nuevo.control = 'unidad' then
    v_nuevo.unidad_medida := 'u';
  end if;
  if v_nuevo.unidad_medida is null or v_nuevo.unidad_medida not in ('u', 'm', 'l', 'kg') then
    raise exception 'Unidad no válida: %. Opciones: u, m, l, kg.', coalesce(v_nuevo.unidad_medida, 'vacía');
  end if;

  -- Mantenimiento
  if v_nuevo.lleva_mantenimiento is null then
    raise exception 'Falta indicar si lleva mantenimiento.';
  end if;
  if not v_nuevo.lleva_mantenimiento then
    if p_cambios ->> 'frecuencia_mant_dias' is not null then
      raise exception 'No lleva mantenimiento, pero tiene frecuencia.';
    end if;
    v_nuevo.frecuencia_mant_dias := null;
  elsif v_nuevo.frecuencia_mant_dias is null then
    raise exception 'Lleva mantenimiento: falta la frecuencia en días.';
  end if;

  -- Familia y subtipo: lo inactivo solo se acepta si ya lo tenía.
  select f.nombre, f.empresa, f.activo into v_fam from public.inv_familias f where f.id = v_nuevo.familia_id;
  if not found or v_fam.empresa <> v_nuevo.empresa then
    raise exception 'Falta la familia, o no existe.';
  end if;
  if not v_fam.activo and v_nuevo.familia_id is distinct from v_actual.familia_id then
    raise exception 'La familia "%" está inactiva.', v_fam.nombre;
  end if;
  if v_nuevo.subtipo_id is not null then
    select s.nombre, s.familia_id, s.activo into v_sub from public.inv_subtipos s where s.id = v_nuevo.subtipo_id;
    if not found or v_sub.familia_id <> v_nuevo.familia_id then
      raise exception 'El subtipo no es de la familia "%".', v_fam.nombre;
    end if;
    if not v_sub.activo and v_nuevo.subtipo_id is distinct from v_actual.subtipo_id then
      raise exception 'El subtipo "%" está inactivo.', v_sub.nombre;
    end if;
  end if;

  -- Un nombre no puede llevar a dos artículos.
  select a.nombre || case when a.activo then '' else ' (inactivo)' end into v_otro from public.inv_catalogo a
   where a.empresa = v_nuevo.empresa and a.id is distinct from p_id
     and public.inv_normalizar(a.nombre) = public.inv_normalizar(v_nuevo.nombre);
  if found then
    raise exception 'Ya existe el artículo "%".', v_otro;
  end if;
  select a.nombre into v_otro
    from public.inv_alias x join public.inv_catalogo a on a.id = x.articulo_id
   where x.empresa = v_nuevo.empresa and x.articulo_id is distinct from p_id
     and public.inv_normalizar(x.alias) = public.inv_normalizar(v_nuevo.nombre);
  if found then
    raise exception '"%" ya es un alias de "%".', v_nuevo.nombre, v_otro;
  end if;

  if p_id is null then
    insert into public.inv_catalogo
      (empresa, nombre, familia_id, subtipo_id, fabricante, modelo, capacidad, unidad_medida, control,
       lleva_mantenimiento, frecuencia_mant_dias, activo, actualizado_por, actualizado_en)
    values
      (v_nuevo.empresa, v_nuevo.nombre, v_nuevo.familia_id, v_nuevo.subtipo_id, v_nuevo.fabricante,
       v_nuevo.modelo, v_nuevo.capacidad, v_nuevo.unidad_medida, v_nuevo.control,
       v_nuevo.lleva_mantenimiento, v_nuevo.frecuencia_mant_dias, v_nuevo.activo, auth.uid(), now())
    returning * into v_nuevo;
    return v_nuevo;
  end if;

  if v_nuevo is not distinct from v_actual then
    raise exception 'No hay cambios para guardar.';
  end if;
  if v_nuevo.control <> v_actual.control
     and (exists (select 1 from public.inv_equipos e where e.articulo_id = p_id)
          or exists (select 1 from public.inv_stock s where s.articulo_id = p_id)) then
    raise exception 'El control no se puede cambiar: el artículo ya tiene equipos o stock.';
  end if;
  if v_nuevo.unidad_medida <> v_actual.unidad_medida
     and exists (select 1 from public.inv_stock s where s.articulo_id = p_id) then
    raise exception 'La unidad no se puede cambiar: el artículo ya tiene stock cargado en %.', v_actual.unidad_medida;
  end if;
  update public.inv_catalogo a
     set nombre = v_nuevo.nombre, familia_id = v_nuevo.familia_id, subtipo_id = v_nuevo.subtipo_id,
         fabricante = v_nuevo.fabricante, modelo = v_nuevo.modelo, capacidad = v_nuevo.capacidad,
         unidad_medida = v_nuevo.unidad_medida, control = v_nuevo.control,
         lleva_mantenimiento = v_nuevo.lleva_mantenimiento,
         frecuencia_mant_dias = v_nuevo.frecuencia_mant_dias, activo = v_nuevo.activo,
         actualizado_por = auth.uid(), actualizado_en = now()
   where a.id = p_id
  returning * into v_nuevo;
  return v_nuevo;
end;
$$;

-- ---------------------------------------------------------------------
-- 9. Alias
--    Agregar o quitar uno cuenta también como un cambio de su artículo: es
--    la única forma de saber quién lo quitó.
-- ---------------------------------------------------------------------
create function public.inv_admin_alias_agregar(p_articulo_id uuid, p_alias text)
returns public.inv_alias
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_alias  public.inv_alias;
  v_texto  text := public.inv_admin_texto(p_alias);
  v_art    record;
  v_otro   text;
begin
  perform public.inv_admin_preparar('{}'::jsonb, array[]::text[]);

  select a.empresa into v_art from public.inv_catalogo a where a.id = p_articulo_id for update;
  if not found then
    raise exception 'El artículo no existe.';
  end if;
  if v_texto is null then
    raise exception 'Falta el alias.';
  end if;

  select a.nombre into v_otro from public.inv_catalogo a
   where a.empresa = v_art.empresa and public.inv_normalizar(a.nombre) = public.inv_normalizar(v_texto);
  if found then
    raise exception 'El alias "%" ya es el nombre del artículo "%".', v_texto, v_otro;
  end if;
  select a.nombre into v_otro
    from public.inv_alias x join public.inv_catalogo a on a.id = x.articulo_id
   where x.empresa = v_art.empresa and public.inv_normalizar(x.alias) = public.inv_normalizar(v_texto);
  if found then
    raise exception 'El alias "%" ya es de "%".', v_texto, v_otro;
  end if;

  insert into public.inv_alias (empresa, articulo_id, alias, actualizado_por, actualizado_en)
  values (v_art.empresa, p_articulo_id, v_texto, auth.uid(), now())
  returning * into v_alias;
  update public.inv_catalogo a set actualizado_por = auth.uid(), actualizado_en = now()
   where a.id = p_articulo_id;
  return v_alias;
end;
$$;

create function public.inv_admin_alias_quitar(p_alias_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_articulo uuid;
begin
  perform public.inv_admin_preparar('{}'::jsonb, array[]::text[]);

  delete from public.inv_alias x where x.id = p_alias_id returning x.articulo_id into v_articulo;
  if not found then
    raise exception 'El alias no existe.';
  end if;
  update public.inv_catalogo a set actualizado_por = auth.uid(), actualizado_en = now()
   where a.id = v_articulo;
end;
$$;

-- ---------------------------------------------------------------------
-- 10. Historial global (solo lectura)
--    EDICION, CAMBIO_ESTADO y MANTENIMIENTO no guardan ubicación. Para poder
--    filtrar, ubicacion_id dice dónde estaba el equipo en ese momento: el
--    destino de su última alta, entrada o revivida anterior. En los demás
--    movimientos queda vacía, porque ya tienen origen o destino.
--    El artículo de un equipo es el que tiene hoy.
-- ---------------------------------------------------------------------
create view public.inv_historial
with (security_invoker = true)
as
select
  m.id,
  m.empresa,
  m.created_at,
  m.creado_por,
  m.tipo,
  m.equipo_id,
  e.codigo                                as equipo_codigo,
  a.id                                    as articulo_id,
  a.nombre                                as articulo_nombre,
  a.unidad_medida,
  m.cantidad,
  m.origen_id,
  m.destino_id,
  case when m.equipo_id is not null and m.origen_id is null and m.destino_id is null then
    coalesce((select d.destino_id
                from public.inv_movimientos d
               where d.equipo_id = m.equipo_id
                 and d.created_at <= m.created_at
                 and d.tipo in ('ALTA', 'TRASLADO_ENTRADA', 'REVIVIR')
                 and d.destino_id is not null
               order by d.created_at desc
               limit 1), e.ubicacion_id)
  end                                     as ubicacion_id,
  m.estado_anterior,
  m.estado_nuevo,
  m.cambios,
  m.motivo,
  m.observaciones,
  m.remito_id,
  r.numero                                as remito_numero,
  m.mantenimiento_id
from public.inv_movimientos m
left join public.inv_equipos  e on e.id = m.equipo_id
left join public.inv_catalogo a on a.id = coalesce(m.articulo_id, e.articulo_id)
left join public.inv_remitos  r on r.id = m.remito_id;

comment on view public.inv_historial is
  'Movimientos con equipo, artículo y remito resueltos, y la ubicación del equipo en ese momento. Para /historial.';

revoke all on table public.inv_historial from public, anon, authenticated;
grant select on table public.inv_historial to authenticated;

-- ---------------------------------------------------------------------
-- 11. Comentarios y permisos
-- ---------------------------------------------------------------------
comment on function public.inv_admin_usuarios() is
  'Cuentas de Supabase Auth con su perfil de inventario, si lo tienen. Solo admin.';
comment on function public.inv_admin_perfil_guardar(uuid, jsonb) is
  'Nombre, rol y activo de una cuenta; si no tiene perfil, lo crea. Solo admin.';
comment on function public.inv_admin_ubicacion_guardar(uuid, jsonb) is
  'Alta (p_id null) o edición de una ubicación. Solo admin.';
comment on function public.inv_admin_lugar_guardar(uuid, jsonb) is
  'Alta (p_id null) o edición de un lugar. Solo admin.';
comment on function public.inv_admin_familia_guardar(uuid, jsonb) is
  'Alta (p_id null) o edición de una familia. Solo admin.';
comment on function public.inv_admin_subtipo_guardar(uuid, jsonb) is
  'Alta (p_id null) o edición de un subtipo. Solo admin.';
comment on function public.inv_admin_articulo_guardar(uuid, jsonb) is
  'Alta (p_id null) o edición de un artículo, con su frecuencia de mantenimiento. Solo admin.';
comment on function public.inv_admin_alias_agregar(uuid, text) is
  'Agrega un alias a un artículo. Solo admin.';
comment on function public.inv_admin_alias_quitar(uuid) is
  'Quita un alias. Solo admin.';

revoke execute on function
  public.inv_admin_usuarios(),
  public.inv_admin_perfil_guardar(uuid, jsonb),
  public.inv_admin_ubicacion_guardar(uuid, jsonb),
  public.inv_admin_lugar_guardar(uuid, jsonb),
  public.inv_admin_familia_guardar(uuid, jsonb),
  public.inv_admin_subtipo_guardar(uuid, jsonb),
  public.inv_admin_articulo_guardar(uuid, jsonb),
  public.inv_admin_alias_agregar(uuid, text),
  public.inv_admin_alias_quitar(uuid)
  from public, anon;

grant execute on function
  public.inv_admin_usuarios(),
  public.inv_admin_perfil_guardar(uuid, jsonb),
  public.inv_admin_ubicacion_guardar(uuid, jsonb),
  public.inv_admin_lugar_guardar(uuid, jsonb),
  public.inv_admin_familia_guardar(uuid, jsonb),
  public.inv_admin_subtipo_guardar(uuid, jsonb),
  public.inv_admin_articulo_guardar(uuid, jsonb),
  public.inv_admin_alias_agregar(uuid, text),
  public.inv_admin_alias_quitar(uuid)
  to authenticated;

-- Las internas y las de los triggers, nadie desde la API.
revoke execute on function
  public.inv_admin_texto(text),
  public.inv_admin_preparar(jsonb, text[]),
  public.inv_perfiles_no_a_si_mismo(),
  public.inv_perfiles_queda_admin()
  from public, anon, authenticated;

commit;
