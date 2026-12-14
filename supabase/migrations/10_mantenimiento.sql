-- =====================================================================
-- 10 · Mantenimiento
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- Qué crea:
--   inv_hoy()                          la fecha de hoy en Argentina (no la UTC del servidor).
--   inv_mantenimientos                 registro de cada mantenimiento hecho a un equipo.
--   inv_movimientos.mantenimiento_id   a qué mantenimiento pertenece cada movimiento MANTENIMIENTO.
--   inv_equipo_registrar_mantenimiento registra un mantenimiento: fechas, estado y movimiento.
--   inv_equipo_fijar_prox_mant         carga a mano la próxima fecha (equipos sin historial).
--   inv_equipos_mantenimiento          vista: estado de mantenimiento calculado de cada equipo.
--   inv_resetear_datos                 (se reemplaza) ahora también vacía los mantenimientos.
--
-- Criterios:
--   - Tipos: preventivo | correctivo. Resultados: OK | Requiere reparación |
--     Fuera de servicio. Descripción (qué se hizo) y responsable (quién lo
--     hizo, puede ser alguien de afuera) son obligatorios; creado_por es
--     quién lo cargó.
--   - Solo el preventivo mueve las fechas del equipo: fecha_ult_mant = la
--     fecha del mantenimiento y fecha_prox_mant = esa fecha + la frecuencia
--     del catálogo. Así fecha_ult_mant es siempre el último preventivo. El
--     correctivo (una reparación) queda registrado y cambia el estado, pero
--     no reemplaza el service.
--   - El preventivo mueve las fechas sea cual sea el resultado: el service se
--     hizo; si encontró un problema, eso lo dice el estado.
--   - Las fechas no retroceden: un preventivo cargado tarde, con fecha
--     anterior al último, queda registrado pero no cambia las fechas.
--   - Preventivo solo en artículos que llevan mantenimiento. Correctivo en
--     cualquier equipo.
--   - La fecha del mantenimiento no puede ser futura.
--   - El estado sigue al resultado: "Requiere reparación" → En reparación;
--     "Fuera de servicio" → Fuera de servicio; "OK" → Disponible si estaba
--     En reparación o Fuera de servicio (si estaba Disponible o En uso, queda igual).
--   - Un MANTENIMIENTO por registro, con mantenimiento_id. estado_anterior y
--     estado_nuevo solo si el estado cambió; "cambios" lleva las fechas
--     antes/después solo si cambiaron.
--   - Equipo inactivo o en tránsito: no se registra ni se fija fecha.
--   - Los mantenimientos no se modifican ni se borran (salvo el reseteo de
--     desarrollo): si hubo un error, se registra otro con la corrección.
--   - Estado de mantenimiento (vista), con la fecha de Argentina:
--       no_lleva  el artículo no lleva mantenimiento;
--       sin_fecha lleva, pero no tiene próxima fecha (no cuenta como vencido);
--       vencido   la próxima fecha ya pasó;
--       proximo   vence hoy o en los próximos 30 días;
--       al_dia    vence en más de 30 días.
--     "Mantenimiento vencido" se calcula: no es un estado del equipo.
--   - Todas las operaciones devuelven el equipo actualizado.
--
-- Seguridad: SECURITY DEFINER (la app no tiene permiso de escritura en las
-- tablas); cada función verifica el rol antes de hacer nada. Operador y
-- admin registran; todos los roles leen. Solo authenticated, nunca anon.
-- La vista corre con los permisos de quien la consulta (security_invoker),
-- así respeta el RLS de equipos y catálogo.
-- Depende de 01 a 09.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Hoy en Argentina
--    El servidor de Supabase usa UTC: desde las 21 h de Argentina,
--    current_date ya sería mañana.
-- ---------------------------------------------------------------------
create function public.inv_hoy()
returns date
language sql
stable
set search_path = ''
as $$
  select (now() at time zone 'America/Argentina/Buenos_Aires')::date;
$$;

comment on function public.inv_hoy() is 'Fecha de hoy en Argentina.';

-- ---------------------------------------------------------------------
-- 2. Mantenimientos
--    Sin updated_at: no se modifican (igual que los movimientos).
-- ---------------------------------------------------------------------
create table public.inv_mantenimientos (
  id             uuid primary key default gen_random_uuid(),
  empresa        text not null default 'cleansea'
                 check (empresa in ('cleansea', 'pl')),
  equipo_id      uuid not null references public.inv_equipos (id) on delete restrict,
  fecha          date not null,
  tipo           text not null check (tipo in ('preventivo', 'correctivo')),
  descripcion    text not null check (btrim(descripcion) <> ''),
  responsable    text not null check (btrim(responsable) <> ''),
  resultado      text not null
                 check (resultado in ('OK', 'Requiere reparación', 'Fuera de servicio')),
  observaciones  text,
  created_at     timestamptz not null default now(),
  -- Restrict, igual que en los movimientos: el registro no se modifica.
  creado_por     uuid default auth.uid()
                 references auth.users (id) on delete restrict
);

create index inv_mantenimientos_equipo on public.inv_mantenimientos (equipo_id, fecha desc);
create index inv_mantenimientos_fecha  on public.inv_mantenimientos (fecha desc);

comment on table public.inv_mantenimientos is
  'Mantenimientos hechos a los equipos. No se modifican ni se borran; solo se insertan desde las funciones del servidor.';
comment on column public.inv_mantenimientos.responsable is
  'Quién hizo el mantenimiento (puede ser externo). Quién lo cargó es creado_por.';

-- ---------------------------------------------------------------------
-- 3. Movimientos: enlace con el mantenimiento
--    Agregar una columna y una restricción no modifica las filas: el
--    bloqueo del historial no se activa. Hoy no hay ningún MANTENIMIENTO,
--    así que la restricción vale desde el primero.
-- ---------------------------------------------------------------------
alter table public.inv_movimientos
  add column mantenimiento_id uuid references public.inv_mantenimientos (id) on delete restrict;

alter table public.inv_movimientos
  add constraint inv_movimientos_mantenimiento
  check ((tipo = 'MANTENIMIENTO') = (mantenimiento_id is not null));

create index inv_movimientos_mantenimiento on public.inv_movimientos (mantenimiento_id)
  where mantenimiento_id is not null;

comment on column public.inv_movimientos.mantenimiento_id is
  'Mantenimiento registrado (solo en movimientos MANTENIMIENTO, y siempre en ellos).';

-- ---------------------------------------------------------------------
-- 4. Bloqueo
--    Modificar: nunca. Vaciar con truncate: nunca. Borrar: solo el reseteo
--    en curso y con entorno desarrollo (mismo criterio que los movimientos).
-- ---------------------------------------------------------------------
create function public.inv_mantenimientos_inmutable()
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
  raise exception 'Los mantenimientos no se modifican ni se borran (operación %): si hubo un error, se registra otro con la corrección.', tg_op;
end;
$$;

create trigger inv_mantenimientos_inmutable
  before update or delete on public.inv_mantenimientos
  for each row execute function public.inv_mantenimientos_inmutable();

create trigger inv_mantenimientos_sin_truncate
  before truncate on public.inv_mantenimientos
  for each statement execute function public.inv_mantenimientos_inmutable();

-- ---------------------------------------------------------------------
-- 5. Registrar un mantenimiento
-- ---------------------------------------------------------------------
create function public.inv_equipo_registrar_mantenimiento(
  p_equipo_id      uuid,
  p_fecha          date,
  p_tipo           text,
  p_descripcion    text,
  p_responsable    text,
  p_resultado      text,
  p_observaciones  text default null
)
returns public.inv_equipos
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_eq           public.inv_equipos;
  v_art          record;
  v_numero       text;
  v_estado       text;
  v_ult          date;
  v_prox         date;
  v_cambios      jsonb := '{}'::jsonb;
  v_mant_id      uuid;
  v_obs          text := nullif(btrim(p_observaciones), '');
begin
  if not public.inv_puede_operar() then
    raise exception 'No tenés permiso para registrar mantenimientos.' using errcode = '42501';
  end if;

  if p_tipo is null or p_tipo not in ('preventivo', 'correctivo') then
    raise exception 'Tipo de mantenimiento no válido: %. Opciones: preventivo, correctivo.',
      coalesce(p_tipo, 'vacío');
  end if;
  if p_resultado is null or p_resultado not in ('OK', 'Requiere reparación', 'Fuera de servicio') then
    raise exception 'Resultado no válido: %. Opciones: OK, Requiere reparación, Fuera de servicio.',
      coalesce(p_resultado, 'vacío');
  end if;
  if p_fecha is null then
    raise exception 'Falta la fecha del mantenimiento.';
  end if;
  if p_fecha > public.inv_hoy() then
    raise exception 'La fecha del mantenimiento (%) no puede ser futura.', to_char(p_fecha, 'DD/MM/YYYY');
  end if;
  if btrim(coalesce(p_descripcion, '')) = '' then
    raise exception 'Falta la descripción: qué se hizo.';
  end if;
  if btrim(coalesce(p_responsable, '')) = '' then
    raise exception 'Falta el responsable: quién hizo el mantenimiento.';
  end if;

  select * into v_eq from public.inv_equipos where id = p_equipo_id for update;
  if not found then
    raise exception 'El equipo no existe.';
  end if;
  if not v_eq.activo then
    raise exception 'El equipo % está inactivo: primero hay que revivirlo.', v_eq.codigo;
  end if;
  if v_eq.remito_en_transito_id is not null then
    select r.numero into v_numero from public.inv_remitos r where r.id = v_eq.remito_en_transito_id;
    raise exception 'El equipo % está en tránsito con el remito %: no se puede registrar el mantenimiento hasta que el remito se confirme, se rechace o se anule.',
      v_eq.codigo, coalesce(v_numero, '(sin número)');
  end if;

  select a.lleva_mantenimiento, a.frecuencia_mant_dias into v_art
    from public.inv_catalogo a where a.id = v_eq.articulo_id;
  if p_tipo = 'preventivo' and not v_art.lleva_mantenimiento then
    raise exception 'El artículo del equipo % no lleva mantenimiento preventivo: registralo como correctivo.', v_eq.codigo;
  end if;

  -- Fechas: solo el preventivo, y sin retroceder.
  v_ult  := v_eq.fecha_ult_mant;
  v_prox := v_eq.fecha_prox_mant;
  if p_tipo = 'preventivo' and (v_ult is null or p_fecha >= v_ult) then
    v_ult  := p_fecha;
    v_prox := p_fecha + v_art.frecuencia_mant_dias;
  end if;

  -- Estado según el resultado.
  v_estado := case p_resultado
                when 'Requiere reparación' then 'En reparación'
                when 'Fuera de servicio'   then 'Fuera de servicio'
                else case when v_eq.estado in ('En reparación', 'Fuera de servicio')
                          then 'Disponible' else v_eq.estado end
              end;

  insert into public.inv_mantenimientos
    (empresa, equipo_id, fecha, tipo, descripcion, responsable, resultado, observaciones)
  values
    (v_eq.empresa, v_eq.id, p_fecha, p_tipo, btrim(p_descripcion), btrim(p_responsable), p_resultado, v_obs)
  returning id into v_mant_id;

  if v_ult is distinct from v_eq.fecha_ult_mant then
    v_cambios := v_cambios || jsonb_build_object('fecha_ult_mant',
      jsonb_build_object('antes', v_eq.fecha_ult_mant, 'despues', v_ult));
  end if;
  if v_prox is distinct from v_eq.fecha_prox_mant then
    v_cambios := v_cambios || jsonb_build_object('fecha_prox_mant',
      jsonb_build_object('antes', v_eq.fecha_prox_mant, 'despues', v_prox));
  end if;

  insert into public.inv_movimientos
    (empresa, tipo, equipo_id, estado_anterior, estado_nuevo, cambios, observaciones, mantenimiento_id)
  values
    (v_eq.empresa, 'MANTENIMIENTO', v_eq.id,
     case when v_estado <> v_eq.estado then v_eq.estado end,
     case when v_estado <> v_eq.estado then v_estado end,
     nullif(v_cambios, '{}'::jsonb), v_obs, v_mant_id);

  update public.inv_equipos e
     set fecha_ult_mant  = v_ult,
         fecha_prox_mant = v_prox,
         estado          = v_estado
   where e.id = v_eq.id
  returning * into v_eq;

  return v_eq;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Fijar a mano la próxima fecha
--    Para los equipos sin historial (la carga inicial no trae fechas, salvo
--    los 42 de "Falta mantenimiento"). Solo en artículos que llevan
--    mantenimiento. Puede ser una fecha pasada (queda vencido) o vacía
--    (queda "sin fecha"). No toca fecha_ult_mant. Deja un EDICION con
--    antes/después, como la edición del equipo.
-- ---------------------------------------------------------------------
create function public.inv_equipo_fijar_prox_mant(
  p_equipo_id      uuid,
  p_fecha          date,
  p_observaciones  text default null
)
returns public.inv_equipos
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_eq      public.inv_equipos;
  v_lleva   boolean;
  v_numero  text;
  v_antes   date;
begin
  if not public.inv_puede_operar() then
    raise exception 'No tenés permiso para cambiar la fecha de mantenimiento.' using errcode = '42501';
  end if;

  select * into v_eq from public.inv_equipos where id = p_equipo_id for update;
  if not found then
    raise exception 'El equipo no existe.';
  end if;
  if not v_eq.activo then
    raise exception 'El equipo % está inactivo: primero hay que revivirlo.', v_eq.codigo;
  end if;
  if v_eq.remito_en_transito_id is not null then
    select r.numero into v_numero from public.inv_remitos r where r.id = v_eq.remito_en_transito_id;
    raise exception 'El equipo % está en tránsito con el remito %: no se puede modificar hasta que el remito se confirme, se rechace o se anule.',
      v_eq.codigo, coalesce(v_numero, '(sin número)');
  end if;

  select a.lleva_mantenimiento into v_lleva
    from public.inv_catalogo a where a.id = v_eq.articulo_id;
  if not v_lleva then
    raise exception 'El artículo del equipo % no lleva mantenimiento: no tiene próxima fecha.', v_eq.codigo;
  end if;

  if p_fecha is not distinct from v_eq.fecha_prox_mant then
    raise exception 'No hay cambios para guardar.';
  end if;

  v_antes := v_eq.fecha_prox_mant;

  update public.inv_equipos e set fecha_prox_mant = p_fecha
   where e.id = v_eq.id
  returning * into v_eq;

  insert into public.inv_movimientos (empresa, tipo, equipo_id, cambios, observaciones)
  values (v_eq.empresa, 'EDICION', v_eq.id,
          jsonb_build_object('fecha_prox_mant', jsonb_build_object('antes', v_antes, 'despues', p_fecha)),
          nullif(btrim(p_observaciones), ''));

  return v_eq;
end;
$$;

-- ---------------------------------------------------------------------
-- 7. Vista: estado de mantenimiento de cada equipo activo
--    La usan la pantalla de mantenimiento y, después, el tablero.
-- ---------------------------------------------------------------------
create view public.inv_equipos_mantenimiento
with (security_invoker = true)
as
select
  e.id                     as equipo_id,
  e.empresa,
  e.codigo,
  e.articulo_id,
  e.ubicacion_id,
  e.lugar_id,
  e.estado,
  e.remito_en_transito_id,
  a.lleva_mantenimiento,
  a.frecuencia_mant_dias,
  e.fecha_ult_mant,
  e.fecha_prox_mant,
  -- Negativo = días de atraso.
  case when a.lleva_mantenimiento then e.fecha_prox_mant - public.inv_hoy() end
                           as dias_para_vencer,
  case
    when not a.lleva_mantenimiento                    then 'no_lleva'
    when e.fecha_prox_mant is null                    then 'sin_fecha'
    when e.fecha_prox_mant <  public.inv_hoy()        then 'vencido'
    when e.fecha_prox_mant <= public.inv_hoy() + 30   then 'proximo'
    else 'al_dia'
  end                      as estado_mant
from public.inv_equipos e
join public.inv_catalogo a on a.id = e.articulo_id
where e.activo;

comment on view public.inv_equipos_mantenimiento is
  'Estado de mantenimiento calculado de cada equipo activo: no_lleva, sin_fecha, vencido, proximo (30 días), al_dia.';

-- ---------------------------------------------------------------------
-- 8. Reseteo de datos: ahora también vacía los mantenimientos
--    Mismo comportamiento que en la 09. Orden: movimientos (apuntan a
--    mantenimientos), mantenimientos (apuntan a equipos), y el resto igual.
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

  -- Habilita el borrado de contadores, movimientos, remitos y mantenimientos solo dentro de esta transacción.
  perform set_config('inv.reseteo', 'on', true);

  delete from public.inv_movimientos;       get diagnostics n = row_count; tabla := 'inv_movimientos';       filas_borradas := n; return next;
  delete from public.inv_mantenimientos;    get diagnostics n = row_count; tabla := 'inv_mantenimientos';    filas_borradas := n; return next;
  delete from public.inv_remito_items;      get diagnostics n = row_count; tabla := 'inv_remito_items';      filas_borradas := n; return next;
  delete from public.inv_stock;             get diagnostics n = row_count; tabla := 'inv_stock';             filas_borradas := n; return next;
  delete from public.inv_equipos;           get diagnostics n = row_count; tabla := 'inv_equipos';           filas_borradas := n; return next;
  delete from public.inv_remitos;           get diagnostics n = row_count; tabla := 'inv_remitos';           filas_borradas := n; return next;
  delete from public.inv_remito_contadores; get diagnostics n = row_count; tabla := 'inv_remito_contadores'; filas_borradas := n; return next;
  delete from public.inv_alias;             get diagnostics n = row_count; tabla := 'inv_alias';             filas_borradas := n; return next;
  delete from public.inv_catalogo;          get diagnostics n = row_count; tabla := 'inv_catalogo';          filas_borradas := n; return next;
  delete from public.inv_subtipos;          get diagnostics n = row_count; tabla := 'inv_subtipos';          filas_borradas := n; return next;
  delete from public.inv_familias;          get diagnostics n = row_count; tabla := 'inv_familias';          filas_borradas := n; return next;
  delete from public.inv_lugares;           get diagnostics n = row_count; tabla := 'inv_lugares';           filas_borradas := n; return next;
  delete from public.inv_contadores;        get diagnostics n = row_count; tabla := 'inv_contadores';        filas_borradas := n; return next;

  perform set_config('inv.reseteo', 'off', true);
end;
$$;

comment on function public.inv_resetear_datos(text) is
  'Borra los datos cargados, el historial, los remitos y los mantenimientos, y reinicia contadores. Solo con inv_config.entorno = desarrollo.';

-- Igual que en la 04, la 05 y la 09: nadie lo puede llamar por la API, solo el SQL Editor (rol postgres).
revoke execute on function public.inv_resetear_datos(text)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 9. Comentarios y permisos
-- ---------------------------------------------------------------------
comment on function public.inv_equipo_registrar_mantenimiento(uuid, date, text, text, text, text, text) is
  'Registra un mantenimiento: el preventivo mueve las fechas, el resultado cambia el estado, deja MANTENIMIENTO. Operador o admin.';
comment on function public.inv_equipo_fijar_prox_mant(uuid, date, text) is
  'Carga a mano la próxima fecha de mantenimiento (o la vacía). Deja EDICION. Operador o admin.';

alter table public.inv_mantenimientos enable row level security;

revoke all on table public.inv_mantenimientos, public.inv_equipos_mantenimiento
  from public, anon, authenticated;

-- Solo lectura para usuarios con perfil. Las funciones del servidor insertan.
grant select on table public.inv_mantenimientos, public.inv_equipos_mantenimiento to authenticated;

create policy inv_mantenimientos_ver on public.inv_mantenimientos
  for select to authenticated using ((select public.inv_puede_ver()));

revoke execute on function
  public.inv_hoy(),
  public.inv_equipo_registrar_mantenimiento(uuid, date, text, text, text, text, text),
  public.inv_equipo_fijar_prox_mant(uuid, date, text)
  from public, anon;

grant execute on function
  public.inv_hoy(),
  public.inv_equipo_registrar_mantenimiento(uuid, date, text, text, text, text, text),
  public.inv_equipo_fijar_prox_mant(uuid, date, text)
  to authenticated;

-- La de trigger, nadie desde la API.
revoke execute on function public.inv_mantenimientos_inmutable()
  from public, anon, authenticated;

commit;
