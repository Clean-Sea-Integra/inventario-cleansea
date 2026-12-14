-- =====================================================================
-- 12 · Importación de datos maestros: ubicaciones, lugares y catálogo
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- Qué crea:
--   inv_importar_ubicaciones   ubicaciones y lugares (una fila por lugar).
--   inv_importar_catalogo      artículos con su familia, subtipo y alias (una fila por artículo).
--   inv_resetear_datos         se reemplaza para poder borrar también las ubicaciones.
--   inv_importar_cerrar        se reemplazan para que una fila pueda avisar y agregar algo a la
--   inv_importar_resumen       vez (ver "agrega" más abajo). Para la 11 no cambia nada.
--
-- Se usan igual que las de la 11: primero simulan (p_cargar = false) y después
-- cargan, todo o nada, solo admin y hasta 2000 filas. Con estas dos se puede
-- cargar el inventario real desde cero, en este orden:
--   ubicaciones y lugares → catálogo → equipos → stock.
--
-- Criterios:
--   - Solo agrega. Lo que ya existe no se modifica nunca.
--   - Si algo ya existe y el archivo trae datos distintos, la fila sale como aviso, con
--     el valor actual y el del archivo (también en "diferencias", para la pantalla):
--       [{"campo": "Unidad", "actual": "u", "archivo": "m"}, ...]
--     Una celda vacía no cuenta como diferencia.
--   - Una fila con aviso puede igual agregar algo (un lugar nuevo, un alias nuevo). En ese
--     caso lleva "agrega": true y cuenta también entre los "nuevos".
--   - Los nombres se comparan sin mayúsculas, acentos ni espacios de más.
--   - El código identifica a la ubicación y el nombre al artículo: si el código ya es de otra
--     ubicación, o el nombre ya es alias de otro artículo, es un error y no un aviso.
--   - Las familias y los subtipos que no existen se crean, y se devuelven aparte
--     ("familias_nuevas", "subtipos_nuevos") para detectar errores de tipeo antes de cargar.
--   - No dejan movimientos: el historial es de equipos y stock. Queda anotado el archivo en
--     inv_importaciones.
--
-- Seguridad: SECURITY DEFINER; verifican que sea admin antes de hacer nada.
-- Solo authenticated puede ejecutarlas, nunca anon.
-- Depende de 01 a 11.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Pasos comunes
-- ---------------------------------------------------------------------

-- Igual que en la 11, pero cuenta también las filas con "agrega".
create or replace function public.inv_importar_cerrar(
  p_tipo        text,
  p_empresa     text,
  p_archivo     text,
  p_huella      text,
  p_repetido    jsonb,
  p_resultados  jsonb[],
  p_cargar      boolean,
  p_repetir     boolean
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_nuevos   integer;
  v_errores  integer;
begin
  select count(*) filter (where x ->> 'resultado' = 'nuevo' or x ? 'agrega'),
         count(*) filter (where x ->> 'resultado' = 'error')
    into v_nuevos, v_errores
    from unnest(p_resultados) x;

  if not coalesce(p_cargar, false) or v_errores > 0 or v_nuevos = 0 then
    raise exception 'Importación deshecha.' using errcode = 'INV00';
  end if;

  if p_repetido is not null and not coalesce(p_repetir, false) then
    raise exception 'Estas mismas filas ya se importaron el % (archivo "%"). Si querés cargarlas de nuevo, hay que confirmarlo.',
      to_char((p_repetido ->> 'fecha')::timestamptz at time zone 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY HH24:MI'),
      p_repetido ->> 'archivo';
  end if;

  insert into public.inv_importaciones (empresa, tipo, archivo, huella, filas, nuevos)
  values (p_empresa, p_tipo, p_archivo, p_huella, cardinality(p_resultados), v_nuevos);
end;
$$;

-- Igual que en la 11, pero "nuevos" cuenta también las filas con "agrega".
create or replace function public.inv_importar_resumen(
  p_resultados  jsonb[],
  p_cargado     boolean,
  p_repetido    jsonb
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'cargado',    p_cargado,
    'repetido',   p_repetido,
    'total',      count(*),
    'nuevos',     count(*) filter (where x.r ->> 'resultado' = 'nuevo' or x.r ? 'agrega'),
    'existentes', count(*) filter (where x.r ->> 'resultado' = 'existente'),
    'avisos',     count(*) filter (where x.r ->> 'resultado' = 'aviso'),
    'errores',    count(*) filter (where x.r ->> 'resultado' = 'error'),
    'filas',      jsonb_agg(case when p_cargado then x.r else x.r - 'codigo_asignado' end order by x.orden)
  )
  from unnest(p_resultados) with ordinality x (r, orden);
$$;

-- Compara un dato cargado con el del archivo. Null si coinciden o si el
-- archivo no trae nada.
create function public.inv_importar_diferencia(p_campo text, p_actual text, p_archivo text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when p_archivo is null
      or public.inv_normalizar(p_archivo) = public.inv_normalizar(coalesce(p_actual, '')) then null
    else jsonb_build_object('campo', p_campo, 'actual', p_actual, 'archivo', p_archivo)
  end;
$$;

-- Las diferencias en una frase: Unidad (actual: u, archivo: m); ...
create function public.inv_importar_diferencias_texto(p_diferencias jsonb[])
returns text
language sql
immutable
set search_path = ''
as $$
  select string_agg(format('%s (actual: %s, archivo: %s)', d ->> 'campo',
                           coalesce(d ->> 'actual', 'vacío'), d ->> 'archivo'), '; ' order by orden) || '.'
    from unnest(p_diferencias) with ordinality x (d, orden);
$$;

-- ---------------------------------------------------------------------
-- 2. Ubicaciones y lugares
--    Columnas: codigo, nombre, tipo, lugar. Una fila por lugar; una
--    ubicación sin lugares va en una fila con el lugar vacío.
--    Obligatorio: codigo. El nombre, solo en una ubicación nueva (alcanza
--    con que esté en su primera fila). Sin tipo, base.
--    Además del resumen común devuelve ubicaciones_nuevas y lugares_nuevos
--    (cantidades).
-- ---------------------------------------------------------------------
create function public.inv_importar_ubicaciones(
  p_filas    jsonb,
  p_archivo  text,
  p_cargar   boolean default false,
  p_repetir  boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_empresa constant text := 'cleansea';
  v_archivo      text := coalesce(nullif(btrim(p_archivo), ''), '(sin nombre)');
  v_huella       text;
  v_repetido     jsonb;
  v_ubicaciones  jsonb;              -- codigo → datos de la ubicación (cargadas y, después, las del archivo)
  v_nombres      jsonb;              -- nombre → codigo
  v_lugares      jsonb;              -- "id de ubicación|nombre" → activo
  v_lugares_archivo jsonb := '{}';   -- "id de ubicación|nombre" → fila
  v_avisadas     jsonb := '{}';      -- ubicaciones ya avisadas, para no repetir en cada lugar
  v_altas        jsonb[] := '{}';    -- ubicaciones a crear
  v_altas_lugar  jsonb[] := '{}';    -- lugares a crear
  v_resultados   jsonb[] := '{}';
  v_cargado      boolean := false;
  r              record;
  v_ubi          jsonb;
  v_codigo       text;
  v_nombre       text;
  v_tipo_texto   text;
  v_tipo         text;
  v_lugar        text;
  v_clave        text;
  v_errores      text[];
  v_avisos       text[];
  v_agregados    text[];
  v_diferencias  jsonb[];
begin
  v_huella   := public.inv_importar_preparar(p_filas, array['codigo', 'nombre', 'tipo', 'lugar'], true);
  v_repetido := public.inv_importar_repetido('ubicaciones', v_huella);

  select coalesce(jsonb_object_agg(u.codigo, jsonb_build_object(
           'id', u.id, 'nombre', u.nombre, 'tipo', u.tipo, 'activo', u.activo, 'nueva', false)), '{}'::jsonb),
         coalesce(jsonb_object_agg(public.inv_normalizar(u.nombre), u.codigo), '{}'::jsonb)
    into v_ubicaciones, v_nombres
    from public.inv_ubicaciones u where u.empresa = c_empresa;

  select coalesce(jsonb_object_agg(l.ubicacion_id || '|' || public.inv_normalizar(l.nombre), l.activo), '{}'::jsonb)
    into v_lugares
    from public.inv_lugares l where l.empresa = c_empresa;

  begin  -- todo lo de este bloque se deshace si es simulación o si hay errores
    for r in
      select t.f, case when jsonb_typeof(t.f -> 'fila') = 'number'
                       then (t.f ->> 'fila')::numeric::integer else t.orden::integer end as fila
        from jsonb_array_elements(p_filas) with ordinality t (f, orden)
       order by t.orden
    loop
      v_errores     := '{}';
      v_avisos      := '{}';
      v_agregados   := '{}';
      v_diferencias := '{}';
      v_codigo      := upper(public.inv_importar_texto(r.f, 'codigo'));
      v_nombre      := public.inv_importar_texto(r.f, 'nombre');
      v_tipo_texto  := public.inv_importar_texto(r.f, 'tipo');
      v_lugar       := public.inv_importar_texto(r.f, 'lugar');
      v_tipo        := case when public.inv_normalizar(v_tipo_texto) in ('base', 'barco')
                            then public.inv_normalizar(v_tipo_texto) end;

      if v_tipo_texto is not null and v_tipo is null then
        v_errores := array_append(v_errores, format('Tipo no válido: "%s". Opciones: base, barco.', v_tipo_texto));
      end if;

      v_ubi := v_ubicaciones -> v_codigo;
      if v_codigo is null then
        v_errores := array_append(v_errores, 'Falta el código de la ubicación.');
      elsif v_ubi is null then
        -- Ubicación nueva
        if v_codigo !~ '^[A-Z0-9]{2,6}$' then
          v_errores := array_append(v_errores, format('Código no válido: "%s". Son de 2 a 6 letras o números, sin espacios.', v_codigo));
        end if;
        if v_nombre is null then
          v_errores := array_append(v_errores, format('Falta el nombre de la ubicación nueva %s.', v_codigo));
        elsif v_nombres ? public.inv_normalizar(v_nombre) then
          v_errores := array_append(v_errores, format('La ubicación "%s" ya existe con otro código (%s).',
            v_nombre, v_nombres ->> public.inv_normalizar(v_nombre)));
        end if;
        if cardinality(v_errores) = 0 then
          v_ubi := jsonb_build_object('id', gen_random_uuid(), 'nombre', v_nombre,
                                      'tipo', coalesce(v_tipo, 'base'), 'activo', true, 'nueva', true);
          v_ubicaciones := v_ubicaciones || jsonb_build_object(v_codigo, v_ubi);
          v_nombres     := v_nombres || jsonb_build_object(public.inv_normalizar(v_nombre), v_codigo);
          v_altas       := array_append(v_altas, v_ubi || jsonb_build_object('codigo', v_codigo));
          v_agregados   := array_append(v_agregados, format('Ubicación nueva: %s.', v_nombre));
        end if;
      else
        -- Ya existe, o está en una fila anterior del archivo
        if v_nombre is not null and public.inv_normalizar(v_nombre) <> public.inv_normalizar(v_ubi ->> 'nombre') then
          v_errores := array_append(v_errores, format('El código %s ya es de "%s", no de "%s".', v_codigo, v_ubi ->> 'nombre', v_nombre));
        end if;
        if v_tipo is not null and v_tipo <> v_ubi ->> 'tipo' then
          if (v_ubi ->> 'nueva')::boolean then
            v_errores := array_append(v_errores, format('La ubicación %s está en el archivo con dos tipos distintos.', v_codigo));
          elsif not v_avisadas ? v_codigo then
            v_avisadas    := v_avisadas || jsonb_build_object(v_codigo, true);
            v_diferencias := array[public.inv_importar_diferencia('Tipo', v_ubi ->> 'tipo', v_tipo)];
            v_avisos      := array_append(v_avisos, 'La ubicación ya existe y no se modifica. Datos distintos: '
                                                    || public.inv_importar_diferencias_texto(v_diferencias));
          end if;
        end if;
      end if;

      if v_lugar is not null and v_ubi is not null then
        v_clave := (v_ubi ->> 'id') || '|' || public.inv_normalizar(v_lugar);
        if v_lugares ? v_clave then
          if not (v_lugares ->> v_clave)::boolean then
            v_avisos := array_append(v_avisos, 'El lugar ya existe, pero está inactivo.');
          end if;
        elsif v_lugares_archivo ? v_clave then
          v_errores := array_append(v_errores, format('El lugar "%s" está repetido en el archivo (fila %s).',
            v_lugar, v_lugares_archivo ->> v_clave));
        elsif not (v_ubi ->> 'activo')::boolean then
          v_errores := array_append(v_errores, format('La ubicación %s está inactiva: no se le pueden agregar lugares.', v_codigo));
        else
          v_lugares_archivo := v_lugares_archivo || jsonb_build_object(v_clave, r.fila);
          v_altas_lugar     := array_append(v_altas_lugar, jsonb_build_object('ubicacion_id', v_ubi ->> 'id', 'nombre', v_lugar));
          v_agregados       := array_append(v_agregados, format('Lugar nuevo en %s: %s.', v_ubi ->> 'nombre', v_lugar));
        end if;
      elsif v_lugar is null and v_ubi is not null and not (v_ubi ->> 'activo')::boolean then
        v_avisos := array_append(v_avisos, 'La ubicación ya existe, pero está inactiva.');
      end if;

      v_resultados := array_append(v_resultados, jsonb_build_object('fila', r.fila)
        || case
             when cardinality(v_errores) > 0
               then jsonb_build_object('resultado', 'error', 'mensaje', array_to_string(v_errores, ' '))
             when cardinality(v_avisos) > 0
               then jsonb_build_object('resultado', 'aviso', 'mensaje', array_to_string(v_avisos || v_agregados, ' '))
             when cardinality(v_agregados) > 0
               then jsonb_build_object('resultado', 'nuevo', 'mensaje', array_to_string(v_agregados, ' '))
             else jsonb_build_object('resultado', 'existente', 'mensaje', 'Ya existe.')
           end
        || case when cardinality(v_errores) = 0 and cardinality(v_avisos) > 0 and cardinality(v_agregados) > 0
                then jsonb_build_object('agrega', true) else '{}'::jsonb end
        || case when cardinality(v_diferencias) > 0
                then jsonb_build_object('diferencias', to_jsonb(v_diferencias)) else '{}'::jsonb end);
    end loop;

    -- Con errores no hace falta guardar: no se va a cargar nada.
    if not exists (select 1 from unnest(v_resultados) x where x ->> 'resultado' = 'error') then
      insert into public.inv_ubicaciones (id, empresa, codigo, nombre, tipo)
      select a.id, c_empresa, a.codigo, a.nombre, a.tipo
        from jsonb_to_recordset(to_jsonb(v_altas)) as a (id uuid, codigo text, nombre text, tipo text);

      insert into public.inv_lugares (empresa, ubicacion_id, nombre)
      select c_empresa, a.ubicacion_id, a.nombre
        from jsonb_to_recordset(to_jsonb(v_altas_lugar)) as a (ubicacion_id uuid, nombre text);
    end if;

    perform public.inv_importar_cerrar('ubicaciones', c_empresa, v_archivo, v_huella, v_repetido,
                                       v_resultados, p_cargar, p_repetir);
    v_cargado := true;
  exception when sqlstate 'INV00' then
    null;  -- simulación, errores o nada nuevo: se deshizo todo
  end;

  return public.inv_importar_resumen(v_resultados, v_cargado, v_repetido)
    || jsonb_build_object('ubicaciones_nuevas', cardinality(v_altas), 'lugares_nuevos', cardinality(v_altas_lugar));
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Catálogo
--    Columnas: nombre, familia, prefijo, subtipo, fabricante, modelo,
--    capacidad, unidad, control, lleva_mantenimiento, frecuencia_mant_dias,
--    alias (varios, separados por ";").
--    Para un artículo nuevo son obligatorios nombre, familia y control; la
--    unidad, solo si se controla por cantidad (por unidad es "u"). Con
--    frecuencia se entiende que lleva mantenimiento.
--    El prefijo hace falta solo para una familia nueva, en cualquiera de
--    sus filas.
--    Un artículo que ya existe no se modifica: solo se le agregan los alias
--    que le falten.
--    Además del resumen común devuelve familias_nuevas, subtipos_nuevos (con
--    la primera fila en que aparecen) y alias_nuevos (cantidad).
-- ---------------------------------------------------------------------
create function public.inv_importar_catalogo(
  p_filas    jsonb,
  p_archivo  text,
  p_cargar   boolean default false,
  p_repetir  boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_empresa constant text := 'cleansea';
  v_archivo          text := coalesce(nullif(btrim(p_archivo), ''), '(sin nombre)');
  v_huella           text;
  v_repetido         jsonb;
  v_catalogo         jsonb;             -- nombre → datos del artículo cargado
  v_alias            jsonb;             -- alias cargado → id y nombre de su artículo
  v_familias         jsonb;             -- nombre → familia (cargadas y, después, las del archivo)
  v_prefijos         jsonb;             -- prefijo → nombre de su familia
  v_prefijos_archivo jsonb;             -- familia → primer prefijo que trae el archivo
  v_subtipos         jsonb;             -- "id de familia|nombre" → subtipo
  v_nombres_archivo  jsonb;             -- nombre de artículo → primera posición en el archivo
  v_alias_archivo    jsonb := '{}';     -- alias de este archivo → fila
  v_altas_familia    jsonb[] := '{}';
  v_altas_subtipo    jsonb[] := '{}';
  v_altas_articulo   jsonb[] := '{}';
  v_altas_alias      jsonb[] := '{}';
  v_resultados       jsonb[] := '{}';
  v_cargado          boolean := false;
  r                  record;
  v_errores          text[];
  v_avisos           text[];
  v_diferencias      jsonb[];
  v_alias_nuevos     text[];
  v_texto            text;
  v_clave            text;
  v_nombre           text;
  v_actual           jsonb;             -- el artículo cargado, si existe
  v_id               uuid;
  v_familia          text;
  v_prefijo          text;
  v_fam              jsonb;
  v_subtipo          text;
  v_sub              jsonb;
  v_unidad           text;
  v_control          text;
  v_lleva_texto      text;
  v_lleva            boolean;
  v_frecuencia       integer;
begin
  v_huella := public.inv_importar_preparar(p_filas, array[
    'nombre', 'familia', 'prefijo', 'subtipo', 'fabricante', 'modelo', 'capacidad', 'unidad',
    'control', 'lleva_mantenimiento', 'frecuencia_mant_dias', 'alias'
  ], true);
  v_repetido := public.inv_importar_repetido('catalogo', v_huella);

  -- Lo que ya está cargado
  select coalesce(jsonb_object_agg(public.inv_normalizar(a.nombre), jsonb_build_object(
           'id', a.id, 'familia', f.nombre, 'subtipo', s.nombre, 'fabricante', a.fabricante,
           'modelo', a.modelo, 'capacidad', a.capacidad, 'unidad', a.unidad_medida, 'control', a.control,
           'lleva', a.lleva_mantenimiento, 'frecuencia', a.frecuencia_mant_dias, 'activo', a.activo)), '{}'::jsonb)
    into v_catalogo
    from public.inv_catalogo a
    join public.inv_familias f on f.id = a.familia_id
    left join public.inv_subtipos s on s.id = a.subtipo_id
   where a.empresa = c_empresa;

  select coalesce(jsonb_object_agg(public.inv_normalizar(x.alias),
                                   jsonb_build_object('id', a.id, 'nombre', a.nombre)), '{}'::jsonb)
    into v_alias
    from public.inv_alias x join public.inv_catalogo a on a.id = x.articulo_id
   where x.empresa = c_empresa;

  select coalesce(jsonb_object_agg(public.inv_normalizar(f.nombre), jsonb_build_object(
           'id', f.id, 'nombre', f.nombre, 'prefijo', f.prefijo, 'activo', f.activo)), '{}'::jsonb),
         coalesce(jsonb_object_agg(f.prefijo, f.nombre), '{}'::jsonb)
    into v_familias, v_prefijos
    from public.inv_familias f where f.empresa = c_empresa;

  select coalesce(jsonb_object_agg(s.familia_id || '|' || public.inv_normalizar(s.nombre),
                                   jsonb_build_object('id', s.id, 'activo', s.activo)), '{}'::jsonb)
    into v_subtipos
    from public.inv_subtipos s where s.empresa = c_empresa;

  -- Lo que hay que saber de todo el archivo antes de ir fila por fila
  select coalesce(jsonb_object_agg(x.clave, x.prefijo), '{}'::jsonb) into v_prefijos_archivo
    from (
      select distinct on (1) public.inv_normalizar(public.inv_importar_texto(t.f, 'familia')) as clave,
             upper(public.inv_importar_texto(t.f, 'prefijo')) as prefijo
        from jsonb_array_elements(p_filas) with ordinality t (f, orden)
       where public.inv_importar_texto(t.f, 'familia') is not null
         and public.inv_importar_texto(t.f, 'prefijo') is not null
       order by 1, t.orden
    ) x;

  select coalesce(jsonb_object_agg(x.clave, x.orden), '{}'::jsonb) into v_nombres_archivo
    from (
      select public.inv_normalizar(public.inv_importar_texto(t.f, 'nombre')) as clave, min(t.orden) as orden
        from jsonb_array_elements(p_filas) with ordinality t (f, orden)
       where public.inv_importar_texto(t.f, 'nombre') is not null
       group by 1
    ) x;

  begin  -- todo lo de este bloque se deshace si es simulación o si hay errores
    for r in
      select t.f, t.orden, case when jsonb_typeof(t.f -> 'fila') = 'number'
                                then (t.f ->> 'fila')::numeric::integer else t.orden::integer end as fila
        from jsonb_array_elements(p_filas) with ordinality t (f, orden)
       order by t.orden
    loop
      v_errores      := '{}';
      v_avisos       := '{}';
      v_diferencias  := '{}';
      v_alias_nuevos := '{}';
      v_actual       := null;
      v_fam          := null;
      v_sub          := null;

      -- Nombre: ¿ya existe, o está repetido?
      v_nombre := public.inv_importar_texto(r.f, 'nombre');
      v_clave  := public.inv_normalizar(v_nombre);
      if v_nombre is null then
        v_errores := array_append(v_errores, 'Falta el nombre del artículo.');
      else
        v_actual := v_catalogo -> v_clave;
        if (v_nombres_archivo ->> v_clave)::bigint <> r.orden then
          v_errores := array_append(v_errores, 'El artículo está repetido en el archivo.');
        elsif v_actual is null and v_alias ? v_clave then
          v_errores := array_append(v_errores, format('"%s" ya es un alias de "%s".', v_nombre, v_alias -> v_clave ->> 'nombre'));
        end if;
      end if;
      v_id := coalesce((v_actual ->> 'id')::uuid, gen_random_uuid());

      -- Lectura de los datos
      v_texto  := public.inv_importar_texto(r.f, 'unidad');
      v_unidad := case when public.inv_normalizar(v_texto) in ('u', 'm', 'l', 'kg') then public.inv_normalizar(v_texto) end;
      if v_texto is not null and v_unidad is null then
        v_errores := array_append(v_errores, format('Unidad no válida: "%s". Opciones: u, m, l, kg.', v_texto));
      end if;

      v_texto   := public.inv_importar_texto(r.f, 'control');
      v_control := case when public.inv_normalizar(v_texto) in ('unidad', 'cantidad') then public.inv_normalizar(v_texto) end;
      if v_texto is not null and v_control is null then
        v_errores := array_append(v_errores, format('Control no válido: "%s". Opciones: unidad, cantidad.', v_texto));
      end if;

      v_texto      := public.inv_importar_texto(r.f, 'frecuencia_mant_dias');
      v_frecuencia := case when v_texto ~ '^\d{1,5}$' then nullif(v_texto::integer, 0) end;
      if v_texto is not null and v_frecuencia is null then
        v_errores := array_append(v_errores, format('Frecuencia no válida: "%s". Es un número entero de días.', v_texto));
      end if;

      v_lleva_texto := public.inv_importar_texto(r.f, 'lleva_mantenimiento');
      v_lleva := case
                   when v_lleva_texto is null then case when v_frecuencia is not null then true end
                   when public.inv_normalizar(v_lleva_texto) in ('si', 'true', 'verdadero') then true
                   when public.inv_normalizar(v_lleva_texto) in ('no', 'false', 'falso')    then false
                 end;
      if v_lleva_texto is not null and v_lleva is null then
        v_errores := array_append(v_errores, format('"Lleva mantenimiento" no válido: "%s". Opciones: Sí, No.', v_lleva_texto));
      elsif v_lleva is false and v_frecuencia is not null then
        v_errores := array_append(v_errores, 'No lleva mantenimiento, pero tiene frecuencia.');
      end if;

      -- Familia: si ya existe, el prefijo tiene que ser el suyo.
      v_familia := public.inv_importar_texto(r.f, 'familia');
      v_prefijo := upper(public.inv_importar_texto(r.f, 'prefijo'));
      v_subtipo := public.inv_importar_texto(r.f, 'subtipo');
      if v_familia is not null then
        v_fam := v_familias -> public.inv_normalizar(v_familia);
        if v_fam is not null and v_prefijo is not null and v_prefijo <> v_fam ->> 'prefijo' then
          v_errores := array_append(v_errores, format('La familia "%s" tiene el prefijo %s, no %s.', v_familia, v_fam ->> 'prefijo', v_prefijo));
        end if;
      end if;

      if v_nombre is null then
        null;  -- sin nombre no se puede seguir
      elsif v_actual is not null then
        -- Ya existe: no se modifica. Se compara lo que trae el archivo.
        v_diferencias := array_remove(array[
          public.inv_importar_diferencia('Familia',    v_actual ->> 'familia',    v_familia),
          public.inv_importar_diferencia('Subtipo',    v_actual ->> 'subtipo',    v_subtipo),
          public.inv_importar_diferencia('Unidad',     v_actual ->> 'unidad',     v_unidad),
          public.inv_importar_diferencia('Control',    v_actual ->> 'control',    v_control),
          public.inv_importar_diferencia('Lleva mantenimiento',
            case when (v_actual ->> 'lleva')::boolean then 'Sí' else 'No' end,
            case v_lleva when true then 'Sí' when false then 'No' end),
          public.inv_importar_diferencia('Frecuencia (días)', v_actual ->> 'frecuencia', v_frecuencia::text),
          public.inv_importar_diferencia('Fabricante', v_actual ->> 'fabricante', public.inv_importar_texto(r.f, 'fabricante')),
          public.inv_importar_diferencia('Modelo',     v_actual ->> 'modelo',     public.inv_importar_texto(r.f, 'modelo')),
          public.inv_importar_diferencia('Capacidad',  v_actual ->> 'capacidad',  public.inv_importar_texto(r.f, 'capacidad'))
        ], null::jsonb);
        if cardinality(v_diferencias) > 0 then
          v_avisos := array_append(v_avisos, 'El artículo ya existe y no se modifica. Datos distintos: '
                                             || public.inv_importar_diferencias_texto(v_diferencias));
        end if;
        if not (v_actual ->> 'activo')::boolean then
          v_avisos := array_append(v_avisos, 'El artículo ya existe, pero está inactivo.');
        end if;
      else
        -- Artículo nuevo
        if v_control is null and public.inv_importar_texto(r.f, 'control') is null then
          v_errores := array_append(v_errores, 'Falta el control (unidad o cantidad).');
        end if;
        if v_unidad is null and public.inv_importar_texto(r.f, 'unidad') is null then
          if v_control = 'cantidad' then
            v_errores := array_append(v_errores, 'Falta la unidad (u, m, l o kg).');
          end if;
          v_unidad := 'u';
        end if;
        if v_lleva and v_frecuencia is null and public.inv_importar_texto(r.f, 'frecuencia_mant_dias') is null then
          v_errores := array_append(v_errores, 'Lleva mantenimiento: falta la frecuencia en días.');
        end if;

        if v_familia is null then
          v_errores := array_append(v_errores, 'Falta la familia.');
        elsif v_fam is null then
          -- Familia nueva: el prefijo puede venir en otra de sus filas.
          v_prefijo := v_prefijos_archivo ->> public.inv_normalizar(v_familia);
          if v_prefijo is null then
            v_errores := array_append(v_errores, format('La familia "%s" es nueva: falta su prefijo de 3 letras.', v_familia));
          elsif v_prefijo !~ '^[A-Z]{3}$' then
            v_errores := array_append(v_errores, format('Prefijo no válido: "%s". Son exactamente 3 letras, sin acentos ni ñ.', v_prefijo));
          elsif v_prefijos ? v_prefijo then
            v_errores := array_append(v_errores, format('El prefijo %s ya es de la familia "%s".', v_prefijo, v_prefijos ->> v_prefijo));
          else
            v_fam := jsonb_build_object('id', gen_random_uuid(), 'nombre', v_familia, 'prefijo', v_prefijo, 'activo', true);
            v_familias      := v_familias || jsonb_build_object(public.inv_normalizar(v_familia), v_fam);
            v_prefijos      := v_prefijos || jsonb_build_object(v_prefijo, v_familia);
            v_altas_familia := array_append(v_altas_familia, v_fam || jsonb_build_object('fila', r.fila));
            if public.inv_importar_texto(r.f, 'prefijo') is not null and upper(public.inv_importar_texto(r.f, 'prefijo')) <> v_prefijo then
              v_errores := array_append(v_errores, format('La familia "%s" está en el archivo con dos prefijos distintos.', v_familia));
            end if;
          end if;
        elsif not (v_fam ->> 'activo')::boolean then
          v_errores := array_append(v_errores, format('La familia "%s" está inactiva.', v_familia));
        end if;

        -- Subtipo (opcional), dentro de su familia
        if v_subtipo is not null and v_fam is not null then
          v_texto := (v_fam ->> 'id') || '|' || public.inv_normalizar(v_subtipo);
          v_sub   := v_subtipos -> v_texto;
          if v_sub is null then
            v_sub := jsonb_build_object('id', gen_random_uuid(), 'activo', true);
            v_subtipos      := v_subtipos || jsonb_build_object(v_texto, v_sub);
            v_altas_subtipo := array_append(v_altas_subtipo, jsonb_build_object(
              'id', v_sub ->> 'id', 'familia_id', v_fam ->> 'id', 'familia', v_fam ->> 'nombre', 'nombre', v_subtipo, 'fila', r.fila));
          elsif not (v_sub ->> 'activo')::boolean then
            v_errores := array_append(v_errores, format('El subtipo "%s" está inactivo.', v_subtipo));
          end if;
        end if;
      end if;

      -- Alias: se agregan los que falten. Un nombre no puede llevar a dos artículos.
      if v_nombre is not null then
        foreach v_texto in array coalesce(regexp_split_to_array(public.inv_importar_texto(r.f, 'alias'), '\s*;\s*'), '{}'::text[]) loop
          v_texto := btrim(v_texto);
          if v_texto = '' or public.inv_normalizar(v_texto) = v_clave then
            continue;  -- vacío, o igual al nombre del propio artículo
          end if;
          if v_alias ? public.inv_normalizar(v_texto) then
            if v_alias -> public.inv_normalizar(v_texto) ->> 'id' is distinct from v_actual ->> 'id' then
              v_errores := array_append(v_errores, format('El alias "%s" ya es de "%s".', v_texto, v_alias -> public.inv_normalizar(v_texto) ->> 'nombre'));
            end if;
          elsif v_catalogo ? public.inv_normalizar(v_texto) or v_nombres_archivo ? public.inv_normalizar(v_texto) then
            v_errores := array_append(v_errores, format('El alias "%s" es el nombre de otro artículo.', v_texto));
          elsif v_alias_archivo ? public.inv_normalizar(v_texto) then
            if (v_alias_archivo ->> public.inv_normalizar(v_texto))::bigint <> r.orden then
              v_errores := array_append(v_errores, format('El alias "%s" está en el archivo para dos artículos distintos.', v_texto));
            end if;
          else
            v_alias_archivo := v_alias_archivo || jsonb_build_object(public.inv_normalizar(v_texto), r.orden);
            v_alias_nuevos  := array_append(v_alias_nuevos, v_texto);
            v_altas_alias   := array_append(v_altas_alias, jsonb_build_object('articulo_id', v_id, 'alias', v_texto));
          end if;
        end loop;
      end if;

      if v_actual is null and cardinality(v_errores) = 0 then
        v_altas_articulo := array_append(v_altas_articulo, jsonb_build_object(
          'id',                   v_id,
          'nombre',               v_nombre,
          'familia_id',           v_fam ->> 'id',
          'subtipo_id',           v_sub ->> 'id',
          'fabricante',           public.inv_importar_texto(r.f, 'fabricante'),
          'modelo',               public.inv_importar_texto(r.f, 'modelo'),
          'capacidad',            public.inv_importar_texto(r.f, 'capacidad'),
          'unidad_medida',        v_unidad,
          'control',              v_control,
          'lleva_mantenimiento',  coalesce(v_lleva, false),
          'frecuencia_mant_dias', v_frecuencia));
      end if;

      v_texto := case when cardinality(v_alias_nuevos) > 0
                      then format('Alias nuevos: %s.', array_to_string(v_alias_nuevos, '; ')) end;
      v_resultados := array_append(v_resultados, jsonb_build_object('fila', r.fila)
        || case
             when cardinality(v_errores) > 0
               then jsonb_build_object('resultado', 'error', 'mensaje', array_to_string(v_errores, ' '))
             when cardinality(v_avisos) > 0
               then jsonb_build_object('resultado', 'aviso', 'mensaje', array_to_string(array_append(v_avisos, v_texto), ' '))
             when v_actual is null
               then jsonb_build_object('resultado', 'nuevo', 'mensaje', v_texto)
             when v_texto is not null
               then jsonb_build_object('resultado', 'nuevo', 'mensaje', 'El artículo ya existe. ' || v_texto)
             else jsonb_build_object('resultado', 'existente', 'mensaje', 'Ya existe.')
           end
        || case when cardinality(v_errores) = 0 and cardinality(v_avisos) > 0 and v_texto is not null
                then jsonb_build_object('agrega', true) else '{}'::jsonb end
        || case when cardinality(v_diferencias) > 0
                then jsonb_build_object('diferencias', to_jsonb(v_diferencias)) else '{}'::jsonb end);
    end loop;

    -- Con errores no hace falta guardar: no se va a cargar nada.
    if not exists (select 1 from unnest(v_resultados) x where x ->> 'resultado' = 'error') then
      insert into public.inv_familias (id, empresa, nombre, prefijo)
      select a.id, c_empresa, a.nombre, a.prefijo
        from jsonb_to_recordset(to_jsonb(v_altas_familia)) as a (id uuid, nombre text, prefijo text);

      insert into public.inv_subtipos (id, empresa, familia_id, nombre)
      select a.id, c_empresa, a.familia_id, a.nombre
        from jsonb_to_recordset(to_jsonb(v_altas_subtipo)) as a (id uuid, familia_id uuid, nombre text);

      insert into public.inv_catalogo (id, empresa, nombre, familia_id, subtipo_id, fabricante, modelo, capacidad,
                                       unidad_medida, control, lleva_mantenimiento, frecuencia_mant_dias)
      select a.id, c_empresa, a.nombre, a.familia_id, a.subtipo_id, a.fabricante, a.modelo, a.capacidad,
             a.unidad_medida, a.control, a.lleva_mantenimiento, a.frecuencia_mant_dias
        from jsonb_to_recordset(to_jsonb(v_altas_articulo)) as a (
               id uuid, nombre text, familia_id uuid, subtipo_id uuid, fabricante text, modelo text, capacidad text,
               unidad_medida text, control text, lleva_mantenimiento boolean, frecuencia_mant_dias integer);

      insert into public.inv_alias (empresa, articulo_id, alias)
      select c_empresa, a.articulo_id, a.alias
        from jsonb_to_recordset(to_jsonb(v_altas_alias)) as a (articulo_id uuid, alias text);
    end if;

    perform public.inv_importar_cerrar('catalogo', c_empresa, v_archivo, v_huella, v_repetido,
                                       v_resultados, p_cargar, p_repetir);
    v_cargado := true;
  exception when sqlstate 'INV00' then
    null;  -- simulación, errores o nada nuevo: se deshizo todo
  end;

  return public.inv_importar_resumen(v_resultados, v_cargado, v_repetido) || jsonb_build_object(
    'familias_nuevas', (select coalesce(jsonb_agg(jsonb_build_object(
                                 'nombre', f ->> 'nombre', 'prefijo', f ->> 'prefijo', 'fila', f -> 'fila') order by orden), '[]'::jsonb)
                          from unnest(v_altas_familia) with ordinality x (f, orden)),
    'subtipos_nuevos', (select coalesce(jsonb_agg(jsonb_build_object(
                                 'nombre', s ->> 'nombre', 'familia', s ->> 'familia', 'fila', s -> 'fila') order by orden), '[]'::jsonb)
                          from unnest(v_altas_subtipo) with ordinality x (s, orden)),
    'alias_nuevos',    cardinality(v_altas_alias));
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Reseteo de datos: opción para borrar también las ubicaciones
--    'BORRAR TODO'                 igual que en la 11: conserva las ubicaciones.
--    'BORRAR TODO Y UBICACIONES'   borra también las ubicaciones, para cargar las
--                                  bases reales desde cero.
--    Las dos, solo en desarrollo y desde el SQL Editor.
-- ---------------------------------------------------------------------
create or replace function public.inv_resetear_datos(p_confirmacion text)
returns table (tabla text, filas_borradas bigint)
language plpgsql
set search_path = ''
as $$
declare
  v_entorno text;
  v_tabla   text;
  n bigint;
begin
  select c.entorno into v_entorno from public.inv_config c;
  if v_entorno is distinct from 'desarrollo' then
    raise exception 'Reseteo bloqueado: el entorno es "%". Solo se permite en desarrollo.',
      coalesce(v_entorno, 'sin configurar');
  end if;
  if p_confirmacion is null or p_confirmacion not in ('BORRAR TODO', 'BORRAR TODO Y UBICACIONES') then
    raise exception 'Para resetear hay que pasar exactamente el texto: BORRAR TODO (conserva las ubicaciones) o BORRAR TODO Y UBICACIONES';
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
  delete from public.inv_importaciones;     get diagnostics n = row_count; tabla := 'inv_importaciones';     filas_borradas := n; return next;

  -- A esta altura ya no queda nada del módulo que use las ubicaciones. Si algo más las
  -- usa, la base no deja borrarlas: se cancela y se deshace todo el reseteo.
  if p_confirmacion = 'BORRAR TODO Y UBICACIONES' then
    begin
      delete from public.inv_ubicaciones;     get diagnostics n = row_count; tabla := 'inv_ubicaciones';       filas_borradas := n; return next;
    exception when foreign_key_violation or restrict_violation then
      get stacked diagnostics v_tabla = table_name;
      raise exception 'Reseteo cancelado: la tabla % todavía usa alguna ubicación. No se borró nada.', v_tabla;
    end;
  end if;

  perform set_config('inv.reseteo', 'off', true);
end;
$$;

comment on function public.inv_resetear_datos(text) is
  'Borra los datos cargados, el historial, los remitos, los mantenimientos y el registro de importaciones, y reinicia contadores. Con BORRAR TODO Y UBICACIONES, también las ubicaciones. Solo con inv_config.entorno = desarrollo.';

-- Igual que antes: nadie lo puede llamar por la API, solo el SQL Editor (rol postgres).
revoke execute on function public.inv_resetear_datos(text)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. Comentarios y permisos
-- ---------------------------------------------------------------------
comment on function public.inv_importar_ubicaciones(jsonb, text, boolean, boolean) is
  'Importa ubicaciones y lugares nuevos. Simula salvo p_cargar = true. Solo admin.';
comment on function public.inv_importar_catalogo(jsonb, text, boolean, boolean) is
  'Importa artículos nuevos con su familia, subtipo y alias. Simula salvo p_cargar = true. Solo admin.';

revoke execute on function
  public.inv_importar_ubicaciones(jsonb, text, boolean, boolean),
  public.inv_importar_catalogo(jsonb, text, boolean, boolean)
  from public, anon;

grant execute on function
  public.inv_importar_ubicaciones(jsonb, text, boolean, boolean),
  public.inv_importar_catalogo(jsonb, text, boolean, boolean)
  to authenticated;

-- Las internas, nadie desde la API. (inv_importar_cerrar e inv_importar_resumen
-- conservan los permisos de la 11: create or replace no los cambia.)
revoke execute on function
  public.inv_importar_diferencia(text, text, text),
  public.inv_importar_diferencias_texto(jsonb[])
  from public, anon, authenticated;

commit;
