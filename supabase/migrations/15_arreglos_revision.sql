-- =====================================================================
-- 15 · Arreglos de la revisión y cierre del reseteo
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- Corrige casos que las migraciones anteriores dejaban pasar.
--
-- Qué se saca:
--   inv_resetear_datos, inv_config     el reseteo deja de existir. Para pruebas hay otra base.
--   excepciones de los candados        historial, mantenimientos, remitos y contadores ya no se
--                                      pueden borrar ni bajar en ningún caso.
-- Qué cambia:
--   inv_admin_articulo_guardar         no cambia la familia ni la unidad de un artículo con
--                                      equipos, aunque estén dados de baja.
--   inv_equipos_alta_bloque            no repite la serie en un mismo artículo, y traba el artículo
--                                      y su familia hasta terminar (alta de la app e importación).
--   inv_equipo_editar                  ídem la serie; no acepta un artículo de una familia inactiva.
--   inv_remito_emitir                  traba el origen, para que su código no cambie en el medio.
--   inv_equipo_registrar_mantenimiento un mantenimiento cargado tarde no pisa lo que se definió después.
--   inv_equipo_fijar_prox_mant         fechas entre 2000 y 2100, como la importación.
--   inv_kpi_perdidas_mensual           junta motivos sin distinguir acentos y suma los recuperados.
--   permisos de las vistas inv_kpi_*   quedan solo con lectura.
-- Qué crea:
--   inv_equipos_serie_unica            índice: una serie por artículo.
--
-- Las funciones van completas: solo cambian las partes comentadas. create or replace conserva
-- los permisos que ya tenían.
-- Depende de 01 a 14.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Cierre del reseteo
--    Los candados quedan sin excepciones: no hay forma de apagarlos con una variable ni
--    con una configuración.
-- ---------------------------------------------------------------------

drop function public.inv_resetear_datos(text);

create or replace function public.inv_movimientos_inmutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'El historial de movimientos no se puede modificar ni borrar (operación %).', tg_op;
end;
$$;

create or replace function public.inv_mantenimientos_inmutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Los mantenimientos no se modifican ni se borran (operación %): si hubo un error, se registra otro con la corrección.', tg_op;
end;
$$;

create or replace function public.inv_remitos_sin_borrar()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Los remitos no se borran (operación %): un remito se anula.', tg_op;
end;
$$;

create or replace function public.inv_contadores_solo_sube()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Los contadores no se pueden borrar (%).', old.prefijo;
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

create or replace function public.inv_remito_contadores_solo_sube()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Los contadores de remitos no se pueden borrar.';
  end if;
  if new.ubicacion_id is distinct from old.ubicacion_id or new.empresa is distinct from old.empresa then
    raise exception 'La ubicación de un contador de remitos no se puede cambiar.';
  end if;
  if new.ultimo_numero < old.ultimo_numero then
    raise exception 'El contador de remitos no puede bajar (de % a %).', old.ultimo_numero, new.ultimo_numero;
  end if;
  return new;
end;
$$;

drop table public.inv_config;

comment on table public.inv_contadores is
  'Último número de código usado por prefijo. Solo sube.';
comment on table public.inv_remito_contadores is
  'Último número de remito usado por ubicación de origen. Solo sube.';

-- ---------------------------------------------------------------------
-- 2. Una serie por artículo
--    Vale también para los equipos dados de baja o perdidos: si aparece uno, se revive.
--    Compara como la importación: sin mayúsculas, acentos ni espacios de más.
-- ---------------------------------------------------------------------

create unique index inv_equipos_serie_unica
  on public.inv_equipos (articulo_id, public.inv_normalizar(numero_serie))
  where numero_serie is not null;

-- Interna: si otro equipo del artículo ya tiene esa serie, el mensaje para mostrar; si no, null.
create function public.inv_equipo_serie_repetida(p_articulo_id uuid, p_numero_serie text, p_equipo_id uuid default null)
returns text
language sql
stable
set search_path = ''
as $$
  select format('Ya existe un equipo de ese artículo con la serie %s: %s%s.', btrim(p_numero_serie), e.codigo,
                case when e.activo then '' else ' (dado de baja o perdido: se puede revivir)' end)
    from public.inv_equipos e
   where e.articulo_id = p_articulo_id
     and e.numero_serie is not null
     and public.inv_normalizar(e.numero_serie) = public.inv_normalizar(p_numero_serie)
     and e.id is distinct from p_equipo_id;
$$;

revoke execute on function public.inv_equipo_serie_repetida(uuid, text, uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Alta de equipos (la usan la app y la importación)
-- ---------------------------------------------------------------------

create or replace function public.inv_equipos_alta_bloque(p_filas jsonb)
returns table (orden integer, equipo_id uuid, codigo text, errores text[])
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
begin
  -- Traba los artículos y sus familias hasta terminar: mientras tanto un admin no les puede
  -- cambiar la familia, el control ni el prefijo. Otras altas a la vez no se frenan.
  perform 1
     from public.inv_catalogo a
     join public.inv_familias fa on fa.id = a.familia_id
    where a.id in (select f.articulo_id from jsonb_to_recordset(p_filas) as f (articulo_id uuid))
    order by a.id
      for share of a, fa;

  -- Reglas. El orden importa: inv_equipo_alta muestra el primer error.
  return query
  with revisadas as (
    select f.orden,
           array_remove(array[
             case when coalesce(f.estado, 'Disponible') not in ('Disponible', 'En uso', 'En reparación', 'Fuera de servicio')
                  then format('Estado no válido: %s.', f.estado) end,
             case when f.condicion is null or f.condicion not in ('Nuevo', 'Usado')
                  then 'La condición tiene que ser Nuevo o Usado.' end,
             case when f.metros <= 0
                  then 'Los metros tienen que ser mayores que cero.' end,
             -- Artículo: tiene que existir, ser "por unidad" y estar activo (con su familia).
             case when a.id is null
                  then 'El artículo no existe.'
                  when a.control <> 'unidad'
                  then 'El artículo se controla por cantidad: va en stock, no como equipo.'
                  when not a.activo or not fa.activo
                  then 'El artículo (o su familia) está inactivo.' end,
             -- Ubicación: activa y de la misma empresa que el artículo.
             case when u.id is null
                  then 'La ubicación no existe.'
                  when not u.activo
                  then 'La ubicación está inactiva.'
                  when u.empresa <> a.empresa
                  then 'La ubicación y el artículo son de empresas distintas.' end,
             -- Lugar (opcional): de esa ubicación y activo.
             case when f.lugar_id is null
                  then null
                  when l.id is null or l.ubicacion_id <> f.ubicacion_id
                  then 'El lugar no pertenece a esa ubicación.'
                  when not l.activo
                  then 'El lugar está inactivo.' end,
             -- Serie (opcional): sin repetir en el artículo.
             public.inv_equipo_serie_repetida(f.articulo_id, f.numero_serie)
           ], null::text) as errores
      from jsonb_to_recordset(p_filas) as f (
             orden integer, articulo_id uuid, ubicacion_id uuid, lugar_id uuid,
             estado text, condicion text, metros numeric, numero_serie text)
      left join public.inv_catalogo    a  on a.id  = f.articulo_id
      left join public.inv_familias    fa on fa.id = a.familia_id
      left join public.inv_ubicaciones u  on u.id  = f.ubicacion_id
      left join public.inv_lugares     l  on l.id  = f.lugar_id
  )
  select r.orden, null::uuid, null::text, r.errores
    from revisadas r
   where cardinality(r.errores) > 0
   order by r.orden;
  if found then
    return;
  end if;

  return query
  with nuevas as materialized (
    select gen_random_uuid() as id, f.*, a.empresa, fa.prefijo,
           row_number() over (partition by a.empresa, fa.prefijo order by f.orden) as puesto,
           count(*)     over (partition by a.empresa, fa.prefijo)                  as total
      from jsonb_to_recordset(p_filas) as f (
             orden integer, articulo_id uuid, ubicacion_id uuid, lugar_id uuid,
             estado text, condicion text, metros numeric,
             fabricante text, numero_serie text, notas text, observaciones text,
             codigo_anterior text, fecha_ult_mant date, fecha_prox_mant date)
      join public.inv_catalogo a  on a.id  = f.articulo_id
      join public.inv_familias fa on fa.id = a.familia_id
  ), contadores as (
    -- El contador solo sube: se suman de una vez todos los números del bloque.
    insert into public.inv_contadores as c (empresa, prefijo, ultimo_numero)
    select n.empresa, n.prefijo, count(*)
      from nuevas n
     group by n.empresa, n.prefijo
     order by n.empresa, n.prefijo
    on conflict (empresa, prefijo)
      do update set ultimo_numero = c.ultimo_numero + excluded.ultimo_numero
    returning c.empresa, c.prefijo, c.ultimo_numero
  ), numeradas as materialized (
    select n.*, format('CS-%s-%s', n.prefijo, lpad((c.ultimo_numero - n.total + n.puesto)::text, 4, '0')) as codigo
      from nuevas n
      join contadores c on c.empresa = n.empresa and c.prefijo = n.prefijo
  ), equipos as (
    insert into public.inv_equipos (
      id, empresa, codigo, codigo_anterior, articulo_id, fabricante, ubicacion_id, lugar_id,
      estado, condicion, numero_serie, metros, notas, fecha_ult_mant, fecha_prox_mant)
    select n.id, n.empresa, n.codigo, nullif(btrim(n.codigo_anterior), ''), n.articulo_id,
           nullif(btrim(n.fabricante), ''), n.ubicacion_id, n.lugar_id,
           coalesce(n.estado, 'Disponible'), n.condicion, nullif(btrim(n.numero_serie), ''),
           n.metros, nullif(btrim(n.notas), ''), n.fecha_ult_mant, n.fecha_prox_mant
      from numeradas n
     order by n.orden
  ), movimientos as (
    insert into public.inv_movimientos (
      empresa, tipo, equipo_id, destino_id, estado_nuevo, cambios, observaciones, created_at)
    select n.empresa, 'ALTA', n.id, n.ubicacion_id, coalesce(n.estado, 'Disponible'), null::jsonb,
           nullif(btrim(n.observaciones), ''), now()
      from numeradas n
    union all
    -- Con la hora del reloj, para que en el historial quede después del ALTA.
    select n.empresa, 'EDICION', n.id, null, null,
           case when n.fecha_ult_mant is null then '{}'::jsonb
                else jsonb_build_object('fecha_ult_mant', jsonb_build_object('antes', null, 'despues', n.fecha_ult_mant)) end
           || case when n.fecha_prox_mant is null then '{}'::jsonb
                   else jsonb_build_object('fecha_prox_mant', jsonb_build_object('antes', null, 'despues', n.fecha_prox_mant)) end,
           nullif(btrim(n.observaciones), ''), clock_timestamp()
      from numeradas n
     where n.fecha_ult_mant is not null or n.fecha_prox_mant is not null
  )
  select n.orden, n.id, n.codigo, null::text[]
    from numeradas n
   order by n.orden;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Editar un equipo
-- ---------------------------------------------------------------------

create or replace function public.inv_equipo_editar(
  p_equipo_id      uuid,
  p_cambios        jsonb,
  p_observaciones  text default null
)
returns public.inv_equipos
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_editables constant text[] := array[
    'articulo_id', 'lugar_id', 'fabricante', 'numero_serie', 'metros', 'condicion', 'notas'
  ];
  v_eq        public.inv_equipos;
  v_nuevo     public.inv_equipos;
  v_ajenos    text[];
  v_art       record;
  v_lugar     record;
  v_repetida  text;
  v_cambios   jsonb;
begin
  if not public.inv_puede_operar() then
    raise exception 'No tenés permiso para editar equipos.' using errcode = '42501';
  end if;

  if p_cambios is null or jsonb_typeof(p_cambios) <> 'object' then
    raise exception 'Los cambios tienen que venir como un objeto JSON.';
  end if;

  select array_agg(k order by k) into v_ajenos
    from jsonb_object_keys(p_cambios) k
   where k <> all (c_editables);
  if v_ajenos is not null then
    raise exception 'Estos campos no se pueden editar acá: %', array_to_string(v_ajenos, ', ');
  end if;

  select * into v_eq from public.inv_equipos where id = p_equipo_id for update;
  if not found then
    raise exception 'El equipo no existe.';
  end if;
  if not v_eq.activo then
    raise exception 'El equipo % está inactivo: primero hay que revivirlo.', v_eq.codigo;
  end if;

  -- El equipo como quedaría: lo que no viene en p_cambios queda igual.
  v_nuevo := jsonb_populate_record(v_eq, p_cambios);
  v_nuevo.fabricante   := nullif(btrim(v_nuevo.fabricante), '');
  v_nuevo.numero_serie := nullif(btrim(v_nuevo.numero_serie), '');
  v_nuevo.notas        := nullif(btrim(v_nuevo.notas), '');

  if v_nuevo.condicion is null or v_nuevo.condicion not in ('Nuevo', 'Usado') then
    raise exception 'La condición tiene que ser Nuevo o Usado.';
  end if;
  if v_nuevo.metros is not null and v_nuevo.metros <= 0 then
    raise exception 'Los metros tienen que ser mayores que cero.';
  end if;

  -- Artículo nuevo: por unidad, activo (con su familia) y de la misma empresa. El código no cambia.
  -- Queda trabado hasta terminar, como en el alta.
  if v_nuevo.articulo_id is distinct from v_eq.articulo_id then
    select a.empresa, a.control, a.activo, f.activo as familia_activa into v_art
      from public.inv_catalogo a
      join public.inv_familias f on f.id = a.familia_id
     where a.id = v_nuevo.articulo_id
       for share of a;
    if not found then
      raise exception 'El artículo no existe.';
    end if;
    if v_art.control <> 'unidad' then
      raise exception 'El artículo se controla por cantidad: no puede ser un equipo.';
    end if;
    if not v_art.activo or not v_art.familia_activa then
      raise exception 'El artículo (o su familia) está inactivo.';
    end if;
    if v_art.empresa <> v_eq.empresa then
      raise exception 'El artículo es de otra empresa.';
    end if;
  end if;

  -- Serie: sin repetir en el artículo.
  if v_nuevo.articulo_id is distinct from v_eq.articulo_id
     or v_nuevo.numero_serie is distinct from v_eq.numero_serie then
    v_repetida := public.inv_equipo_serie_repetida(v_nuevo.articulo_id, v_nuevo.numero_serie, v_eq.id);
    if v_repetida is not null then
      raise exception '%', v_repetida;
    end if;
  end if;

  -- Lugar nuevo: de la misma ubicación (cambiar de ubicación es un traslado) y activo.
  if v_nuevo.lugar_id is distinct from v_eq.lugar_id and v_nuevo.lugar_id is not null then
    select l.ubicacion_id, l.activo into v_lugar
      from public.inv_lugares l where l.id = v_nuevo.lugar_id;
    if not found or v_lugar.ubicacion_id <> v_eq.ubicacion_id then
      raise exception 'El lugar no pertenece a la ubicación del equipo. Para cambiar de ubicación se usa un remito.';
    end if;
    if not v_lugar.activo then
      raise exception 'El lugar está inactivo.';
    end if;
  end if;

  -- Solo lo que cambió, con antes y después.
  select jsonb_object_agg(k, jsonb_build_object('antes', to_jsonb(v_eq) -> k,
                                                'despues', to_jsonb(v_nuevo) -> k))
    into v_cambios
    from unnest(c_editables) k
   where (to_jsonb(v_eq) -> k) is distinct from (to_jsonb(v_nuevo) -> k);
  if v_cambios is null then
    raise exception 'No hay cambios para guardar.';
  end if;

  update public.inv_equipos e
     set articulo_id  = v_nuevo.articulo_id,
         lugar_id     = v_nuevo.lugar_id,
         fabricante   = v_nuevo.fabricante,
         numero_serie = v_nuevo.numero_serie,
         metros       = v_nuevo.metros,
         condicion    = v_nuevo.condicion,
         notas        = v_nuevo.notas
   where e.id = v_eq.id
  returning * into v_eq;

  insert into public.inv_movimientos (empresa, tipo, equipo_id, cambios, observaciones)
  values (v_eq.empresa, 'EDICION', v_eq.id, v_cambios, nullif(btrim(p_observaciones), ''));

  return v_eq;
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Emitir un remito
-- ---------------------------------------------------------------------

create or replace function public.inv_remito_emitir(
  p_origen_id      uuid,
  p_destino_id     uuid,
  p_items          jsonb,
  p_transportista  text default null,
  p_observaciones  text default null
)
returns public.inv_remitos
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_max_items  constant integer := 500;
  v_origen     record;
  v_destino    record;
  v_item       jsonb;
  v_numero     integer;
  v_remito     public.inv_remitos;
  v_eq         public.inv_equipos;
  v_linea      public.inv_stock;
  v_art        record;
  v_antes      numeric;
  r            record;
begin
  if not public.inv_puede_operar() then
    raise exception 'No tenés permiso para emitir remitos.' using errcode = '42501';
  end if;

  -- Origen y destino: distintos, de la misma empresa; el destino, activo.
  -- El origen queda trabado: su código va en el número del remito.
  if p_origen_id = p_destino_id then
    raise exception 'El origen y el destino tienen que ser ubicaciones distintas.';
  end if;
  select u.empresa, u.codigo, u.activo into v_origen
    from public.inv_ubicaciones u where u.id = p_origen_id for share;
  if not found then
    raise exception 'La ubicación de origen no existe.';
  end if;
  select u.empresa, u.codigo, u.activo into v_destino
    from public.inv_ubicaciones u where u.id = p_destino_id;
  if not found then
    raise exception 'La ubicación de destino no existe.';
  end if;
  if not v_destino.activo then
    raise exception 'La ubicación de destino está inactiva.';
  end if;
  if v_origen.empresa <> v_destino.empresa then
    raise exception 'El origen y el destino son de empresas distintas.';
  end if;

  -- Forma de los ítems.
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'El remito tiene que llevar al menos un ítem.';
  end if;
  if jsonb_array_length(p_items) > c_max_items then
    raise exception 'Un remito puede llevar hasta % ítems.', c_max_items;
  end if;

  for v_item in select e from jsonb_array_elements(p_items) e loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'Ítem no válido: %. Cada ítem es {"equipo_id": ...} o {"stock_id": ..., "cantidad": N}.', v_item;
    end if;
    if exists (select 1 from jsonb_object_keys(v_item) k where k not in ('equipo_id', 'stock_id', 'cantidad'))
       or not (
         (v_item ? 'equipo_id' and not v_item ? 'stock_id' and not v_item ? 'cantidad'
          and jsonb_typeof(v_item -> 'equipo_id') = 'string')
         or
         (v_item ? 'stock_id' and v_item ? 'cantidad' and not v_item ? 'equipo_id'
          and jsonb_typeof(v_item -> 'stock_id') = 'string'
          and jsonb_typeof(v_item -> 'cantidad') = 'number')
       ) then
      raise exception 'Ítem no válido: %. Cada ítem es {"equipo_id": ...} o {"stock_id": ..., "cantidad": N}.', v_item;
    end if;
  end loop;

  if exists (select 1 from jsonb_array_elements(p_items) e where e ? 'equipo_id'
              group by lower(e ->> 'equipo_id') having count(*) > 1)
     or exists (select 1 from jsonb_array_elements(p_items) e where e ? 'stock_id'
                 group by lower(e ->> 'stock_id') having count(*) > 1) then
    raise exception 'Hay ítems repetidos: cada equipo o línea de stock va una sola vez.';
  end if;

  -- Número: el contador del origen sube uno (si no existe, arranca en 1).
  insert into public.inv_remito_contadores as c (empresa, ubicacion_id, ultimo_numero)
  values (v_origen.empresa, p_origen_id, 1)
  on conflict (ubicacion_id) do update set ultimo_numero = c.ultimo_numero + 1
  returning c.ultimo_numero into v_numero;

  insert into public.inv_remitos (empresa, numero, origen_id, destino_id, transportista, observaciones)
  values (v_origen.empresa,
          'CS-' || v_origen.codigo || '-' || lpad(v_numero::text, greatest(3, length(v_numero::text)), '0'),
          p_origen_id, p_destino_id,
          nullif(btrim(p_transportista), ''), nullif(btrim(p_observaciones), ''))
  returning * into v_remito;

  perform set_config('inv.remito', 'on', true);

  -- Equipos (en orden de id, para bloquear siempre en el mismo orden).
  for r in
    select (e ->> 'equipo_id')::uuid as equipo_id
      from jsonb_array_elements(p_items) e
     where e ? 'equipo_id'
     order by 1
  loop
    select * into v_eq from public.inv_equipos where id = r.equipo_id for update;
    if not found then
      raise exception 'El equipo % no existe.', r.equipo_id;
    end if;
    if not v_eq.activo then
      raise exception 'El equipo % está inactivo (%): no se puede trasladar.', v_eq.codigo, v_eq.tipo_baja;
    end if;
    if v_eq.remito_en_transito_id is not null then
      raise exception 'El equipo % ya está en tránsito con el remito %.', v_eq.codigo,
        (select x.numero from public.inv_remitos x where x.id = v_eq.remito_en_transito_id);
    end if;
    if v_eq.ubicacion_id <> p_origen_id then
      raise exception 'El equipo % no está en % (origen del remito).', v_eq.codigo, v_origen.codigo;
    end if;

    update public.inv_equipos e set remito_en_transito_id = v_remito.id where e.id = v_eq.id;

    insert into public.inv_remito_items (empresa, remito_id, equipo_id)
    values (v_remito.empresa, v_remito.id, v_eq.id);

    insert into public.inv_movimientos (empresa, tipo, equipo_id, origen_id, destino_id, remito_id)
    values (v_remito.empresa, 'TRASLADO_SALIDA', v_eq.id, p_origen_id, p_destino_id, v_remito.id);
  end loop;

  -- Stock (en orden de id de línea).
  for r in
    select (e ->> 'stock_id')::uuid as stock_id, (e ->> 'cantidad')::numeric as cantidad
      from jsonb_array_elements(p_items) e
     where e ? 'stock_id'
     order by 1
  loop
    select * into v_linea from public.inv_stock where id = r.stock_id for update;
    if not found then
      raise exception 'La línea de stock % no existe.', r.stock_id;
    end if;
    select a.nombre, a.unidad_medida into v_art
      from public.inv_catalogo a where a.id = v_linea.articulo_id;
    if v_linea.ubicacion_id <> p_origen_id then
      raise exception 'La línea de stock de % no está en % (origen del remito).', v_art.nombre, v_origen.codigo;
    end if;

    perform public.inv_stock_validar_cantidad(r.cantidad, v_art.unidad_medida, 'La cantidad de ' || v_art.nombre);
    if r.cantidad <= 0 then
      raise exception 'La cantidad de % tiene que ser mayor que cero.', v_art.nombre;
    end if;
    if r.cantidad > v_linea.cantidad then
      raise exception 'No alcanza %: hay % % y se quieren enviar % %.', v_art.nombre,
        trim_scale(v_linea.cantidad), v_art.unidad_medida, trim_scale(r.cantidad), v_art.unidad_medida;
    end if;

    v_antes := v_linea.cantidad;

    update public.inv_stock s set cantidad = s.cantidad - r.cantidad
     where s.id = v_linea.id
    returning * into v_linea;

    insert into public.inv_remito_items (empresa, remito_id, stock_origen_id, articulo_id, cantidad)
    values (v_remito.empresa, v_remito.id, v_linea.id, v_linea.articulo_id, r.cantidad);

    insert into public.inv_movimientos (empresa, tipo, articulo_id, cantidad, origen_id, destino_id,
                                        cambios, remito_id)
    values (v_remito.empresa, 'TRASLADO_SALIDA', v_linea.articulo_id, r.cantidad, p_origen_id, p_destino_id,
            jsonb_build_object('lugar_id', v_linea.lugar_id,
                               'cantidad', jsonb_build_object('antes', v_antes, 'despues', v_linea.cantidad)),
            v_remito.id);
  end loop;

  perform set_config('inv.remito', 'off', true);

  return v_remito;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Registrar un mantenimiento
--    Se puede cargar tarde, con la fecha en que se hizo. Lo que se definió después de esa
--    fecha manda:
--      - si la próxima fecha se fijó a mano después, el preventivo la puede adelantar en el
--        calendario, pero nunca hacerla retroceder;
--      - si el estado cambió después, un resultado OK no pasa el equipo a Disponible. Un mal
--        resultado sí cambia el estado siempre: ante la duda, el equipo no queda disponible.
-- ---------------------------------------------------------------------

create or replace function public.inv_equipo_registrar_mantenimiento(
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
  v_fijada       date;   -- último día en que se fijó a mano la próxima fecha
  v_cambio       date;   -- día del último cambio de estado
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
  if p_fecha < date '2000-01-01' then
    raise exception 'Revisá el año de la fecha del mantenimiento (%).', to_char(p_fecha, 'DD/MM/YYYY');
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
    select max((m.created_at at time zone 'America/Argentina/Buenos_Aires')::date) into v_fijada
      from public.inv_movimientos m
     where m.equipo_id = v_eq.id and m.tipo = 'EDICION' and m.cambios ? 'fecha_prox_mant';
    if p_fecha < v_fijada then
      v_prox := greatest(v_prox, v_eq.fecha_prox_mant);
    end if;
  end if;

  -- Estado según el resultado.
  v_estado := case p_resultado
                when 'Requiere reparación' then 'En reparación'
                when 'Fuera de servicio'   then 'Fuera de servicio'
                else case when v_eq.estado in ('En reparación', 'Fuera de servicio')
                          then 'Disponible' else v_eq.estado end
              end;
  if p_resultado = 'OK' and v_estado <> v_eq.estado then
    -- Si lo cambió otro mantenimiento, vale el día en que se hizo, no el día en que se cargó.
    select max(coalesce(mt.fecha, (m.created_at at time zone 'America/Argentina/Buenos_Aires')::date)) into v_cambio
      from public.inv_movimientos m
      left join public.inv_mantenimientos mt on mt.id = m.mantenimiento_id
     where m.equipo_id = v_eq.id and m.estado_nuevo is not null;
    if p_fecha < v_cambio then
      v_estado := v_eq.estado;
    end if;
  end if;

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
-- 7. Fijar la próxima fecha
-- ---------------------------------------------------------------------

create or replace function public.inv_equipo_fijar_prox_mant(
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

  if p_fecha not between date '2000-01-01' and date '2100-12-31' then
    raise exception 'Revisá el año de la próxima fecha (%).', to_char(p_fecha, 'DD/MM/YYYY');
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
-- 8. Artículos: familia y unidad bloqueadas con equipos
--    El artículo queda trabado desde que se lee (for update), así que un alta a la vez espera
--    o ya se ve acá.
-- ---------------------------------------------------------------------

create or replace function public.inv_admin_articulo_guardar(p_id uuid, p_cambios jsonb)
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
     and (exists (select 1 from public.inv_equipos e where e.articulo_id = p_id)
          or exists (select 1 from public.inv_stock s where s.articulo_id = p_id)) then
    raise exception 'La unidad no se puede cambiar: el artículo ya tiene equipos o stock cargado en %.', v_actual.unidad_medida;
  end if;
  -- Los códigos de los equipos llevan el prefijo de la familia y son permanentes.
  if v_nuevo.familia_id <> v_actual.familia_id
     and exists (select 1 from public.inv_equipos e where e.articulo_id = p_id) then
    raise exception 'La familia no se puede cambiar: el artículo ya tiene equipos. Creá otro artículo en la familia correcta y cambiáselo a cada equipo.';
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
-- 9. Tablero: pérdidas por mes y motivo
--    Los motivos se juntan sin distinguir mayúsculas, acentos ni espacios de más, y se muestra
--    la forma más usada. equipos_recuperados: de los perdidos, cuántos se revivieron después.
-- ---------------------------------------------------------------------

create or replace view public.inv_kpi_perdidas_mensual with (security_invoker = true) as
select
  m.empresa,
  date_trunc('month', m.created_at at time zone 'America/Argentina/Buenos_Aires')::date as mes,
  mode() within group (order by lower(regexp_replace(btrim(m.motivo), '\s+', ' ', 'g'))) as motivo,
  count(*) filter (where m.equipo_id is not null)                        as equipos,
  coalesce(sum(m.cantidad) filter (where m.equipo_id is null), 0)        as cantidad_stock,
  count(*)                                                               as movimientos,
  count(*) filter (where exists (select 1 from public.inv_movimientos r
                                  where r.equipo_id = m.equipo_id and r.tipo = 'REVIVIR'
                                    and r.created_at > m.created_at))    as equipos_recuperados
from public.inv_movimientos m
where m.tipo = 'PERDIDA'
group by m.empresa, 2, public.inv_normalizar(m.motivo);

comment on view public.inv_kpi_perdidas_mensual is
  'Pérdidas por mes (hora de Argentina) y motivo, sin distinguir mayúsculas ni acentos, con los equipos que después se recuperaron.';

-- La vista corre con los permisos de quien mira. Solo transforma el texto que recibe.
grant execute on function public.inv_normalizar(text) to authenticated;

-- La 13 no les sacó a estas vistas los permisos por defecto: quedan solo con lectura.
revoke all on public.inv_kpi_disponibilidad, public.inv_kpi_stock_bajo_minimo,
              public.inv_kpi_remitos_pendientes, public.inv_kpi_stock_en_transito,
              public.inv_kpi_perdidas_mensual, public.inv_kpi_sin_movimiento
  from public, anon, authenticated;
grant select on public.inv_kpi_disponibilidad, public.inv_kpi_stock_bajo_minimo,
                public.inv_kpi_remitos_pendientes, public.inv_kpi_stock_en_transito,
                public.inv_kpi_perdidas_mensual, public.inv_kpi_sin_movimiento
  to authenticated;

commit;
