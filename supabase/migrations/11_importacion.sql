-- =====================================================================
-- 11 · Importación de equipos, stock y fechas de mantenimiento
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- Qué crea:
--   inv_importaciones          registro de cada archivo cargado (quién, cuándo, cuál, cuántas filas).
--   inv_importar_equipos       da de alta equipos nuevos.
--   inv_importar_stock         crea líneas de stock nuevas.
--   inv_importar_fechas_mant   completa fechas de mantenimiento vacías en equipos que ya existen.
--   inv_equipos_alta_bloque    reglas y guardado del alta, para muchos equipos a la vez (interna).
--   inv_stock_ingreso_bloque   lo mismo para el ingreso de stock (interna).
--   inv_equipo_alta            se reemplaza: ahora es un bloque de 1. Mismo comportamiento que en la 06.
--   inv_stock_ingreso          se reemplaza: ahora es un bloque de 1. Mismo comportamiento que en la 08.
--   inv_stock_validar_cantidad se reemplaza: usa la misma regla que el ingreso en bloque.
--   inv_resetear_datos         se reemplaza para que también vacíe inv_importaciones.
--
-- Cómo se usan:
--   La pantalla lee el Excel y manda las filas como JSON. Cada función tiene
--   dos modos:
--     p_cargar = false   simula: hace la carga de verdad y la deshace. Así muestra
--                        exactamente lo que pasaría, sin gastar códigos.
--     p_cargar = true    carga. Todo o nada: si una fila tiene error, no se carga ninguna.
--   Las dos devuelven lo mismo:
--     {"cargado", "repetido", "total", "nuevos", "existentes", "avisos", "errores",
--      "filas": [{"fila", "resultado", "mensaje", "codigo" | "codigo_asignado"}]}
--   resultado: nuevo | existente (se saltea) | aviso (se saltea, conviene mirarlo) | error.
--
-- Criterios:
--   - La importación solo agrega: nunca modifica ni borra lo que ya está cargado.
--   - Solo admin. Hasta 2000 filas por archivo.
--   - Artículos por nombre o alias; ubicaciones por código o nombre; lugares por nombre
--     dentro de su ubicación. Sin importar mayúsculas, acentos ni espacios de más.
--     Lo que no existe da error: acá no se crea nada del catálogo (eso es la migración 12).
--   - Equipos: si el artículo ya tiene un equipo con esa serie, se saltea. Sin serie no
--     hay forma de reconocerlo (hay muchos idénticos): siempre es nuevo.
--   - Si el mismo contenido ya se cargó antes, avisa, y para cargarlo de nuevo hay que
--     confirmarlo (p_repetir = true).
--   - Stock: si la línea (artículo + ubicación + lugar) ya existe, se saltea: no suma.
--   - Fechas: se busca por código y solo se completa lo vacío. Sirve para volver a subir
--     la exportación de equipos con las fechas agregadas.
--   - La app y la importación comparten las funciones en bloque: las reglas del alta y del
--     ingreso están escritas una sola vez y dejan los mismos movimientos (ALTA, INGRESO).
--     Las fechas dejan un EDICION con antes/después.
--   - En bloque y no de a una: 2000 altas sueltas tardaban unos 7 s, y Supabase corta las
--     llamadas de la app a los 8 s.
--
-- Seguridad: SECURITY DEFINER; verifican que sea admin antes de hacer nada.
-- Solo authenticated puede ejecutar las tres, nunca anon. Las internas no se
-- pueden llamar desde la API.
-- Depende de 01 a 10.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Registro de importaciones
--    "Quién" es creado_por y "cuándo" es created_at. Sin updated_at: no se
--    modifica. Solo se anota lo que se cargó, no las simulaciones.
--    Los tipos 'catalogo' y 'ubicaciones' los usa la migración 12.
-- ---------------------------------------------------------------------
create table public.inv_importaciones (
  id          uuid primary key default gen_random_uuid(),
  empresa     text not null default 'cleansea'
              check (empresa in ('cleansea', 'pl')),
  tipo        text not null
              check (tipo in ('equipos', 'stock', 'fechas_mant', 'catalogo', 'ubicaciones')),
  archivo     text not null check (btrim(archivo) <> ''),
  -- Resumen del contenido: dos archivos con las mismas filas tienen la misma huella.
  huella      text not null,
  filas       integer not null check (filas > 0),
  nuevos      integer not null check (nuevos > 0),
  created_at  timestamptz not null default now(),
  creado_por  uuid default auth.uid()
              references auth.users (id) on delete set null
);

create index inv_importaciones_huella on public.inv_importaciones (tipo, huella);

comment on table public.inv_importaciones is
  'Archivos importados. Sirve para avisar si el mismo contenido se quiere cargar dos veces.';

-- ---------------------------------------------------------------------
-- 2. Lectura de datos (internas)
--    Devuelven null si el dato está vacío o no se entiende; el mensaje lo
--    arma cada importación.
-- ---------------------------------------------------------------------

-- Para comparar nombres: mismo criterio que normalizar() en src/lib/formatos.js.
-- chr(160) es el espacio "duro" que suele venir de Excel y de la web.
create function public.inv_normalizar(p_texto text)
returns text
language sql
immutable
set search_path = ''
as $$
  select btrim(regexp_replace(
           lower(regexp_replace(normalize(replace(p_texto, chr(160), ' '), NFD), '[̀-ͯ]', '', 'g')),
           '\s+', ' ', 'g'));
$$;

-- Un campo de la fila como texto, sin espacios en las puntas.
create function public.inv_importar_texto(p_fila jsonb, p_campo text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(regexp_replace(replace(p_fila ->> p_campo, chr(160), ' '), '^\s+|\s+$', '', 'g'), '');
$$;

-- Número con coma o punto y hasta 2 decimales. "1.000" no se acepta: podría ser mil o uno.
create function public.inv_importar_numero(p_texto text)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select case when p_texto ~ '^\d{1,10}([.,]\d{1,2})?$'
              then replace(p_texto, ',', '.')::numeric end;
$$;

-- Fecha como AAAA-MM-DD o DD/MM/AAAA, entre 2000 y 2100 (para frenar errores de tipeo).
create function public.inv_importar_fecha(p_texto text)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_partes  text[];
  v_fecha   date;
begin
  if p_texto ~ '^\d{4}-\d{2}-\d{2}$' then
    v_partes := string_to_array(p_texto, '-');
    v_fecha  := make_date(v_partes[1]::int, v_partes[2]::int, v_partes[3]::int);
  elsif p_texto ~ '^\d{1,2}/\d{1,2}/\d{4}$' then
    v_partes := string_to_array(p_texto, '/');
    v_fecha  := make_date(v_partes[3]::int, v_partes[2]::int, v_partes[1]::int);
  end if;
  if v_fecha not between date '2000-01-01' and date '2100-12-31' then
    return null;
  end if;
  return v_fecha;
exception when datetime_field_overflow then
  return null;  -- por ejemplo, 31/02/2026
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Diccionarios nombre → id (internas)
--    Se arman una sola vez por importación, para no buscar en las tablas
--    fila por fila. Si un nombre corresponde a más de uno, vale 'AMBIGUO'.
-- ---------------------------------------------------------------------

-- Artículos por nombre o alias. Si coinciden, manda el nombre del catálogo.
create function public.inv_importar_mapa_articulos(p_empresa text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with nombres as (
    select public.inv_normalizar(a.nombre) as clave, a.id, 1 as orden
      from public.inv_catalogo a where a.empresa = p_empresa
    union all
    select public.inv_normalizar(x.alias), x.articulo_id, 2
      from public.inv_alias x where x.empresa = p_empresa
  ), ordenados as (
    select n.*, min(n.orden) over (partition by n.clave) as primero from nombres n
  ), claves as (
    select o.clave, case when count(distinct o.id) = 1 then min(o.id::text) else 'AMBIGUO' end as valor
      from ordenados o where o.orden = o.primero group by o.clave
  )
  select coalesce(jsonb_object_agg(c.clave, c.valor), '{}'::jsonb) from claves c;
$$;

-- Ubicaciones por código o nombre. Si coinciden, manda el código.
create function public.inv_importar_mapa_ubicaciones(p_empresa text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with nombres as (
    select public.inv_normalizar(u.codigo) as clave, u.id, 1 as orden
      from public.inv_ubicaciones u where u.empresa = p_empresa
    union all
    select public.inv_normalizar(u.nombre), u.id, 2
      from public.inv_ubicaciones u where u.empresa = p_empresa
  ), ordenados as (
    select n.*, min(n.orden) over (partition by n.clave) as primero from nombres n
  ), claves as (
    select o.clave, case when count(distinct o.id) = 1 then min(o.id::text) else 'AMBIGUO' end as valor
      from ordenados o where o.orden = o.primero group by o.clave
  )
  select coalesce(jsonb_object_agg(c.clave, c.valor), '{}'::jsonb) from claves c;
$$;

-- Lugares: la clave es "id de la ubicación|nombre del lugar".
create function public.inv_importar_mapa_lugares(p_empresa text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with claves as (
    select l.ubicacion_id || '|' || public.inv_normalizar(l.nombre) as clave,
           case when count(*) = 1 then min(l.id::text) else 'AMBIGUO' end as valor
      from public.inv_lugares l where l.empresa = p_empresa
     group by 1
  )
  select coalesce(jsonb_object_agg(c.clave, c.valor), '{}'::jsonb) from claves c;
$$;

-- ---------------------------------------------------------------------
-- 4. Pasos comunes a todas las importaciones (internas)
-- ---------------------------------------------------------------------

-- Antes de leer las filas: permiso, formato y columnas. Devuelve la huella.
-- Con p_estricto, una columna desconocida frena todo (sería un dato que se
-- pierde sin avisar); sin él, las que sobran se ignoran.
create function public.inv_importar_preparar(
  p_filas     jsonb,
  p_columnas  text[],
  p_estricto  boolean
)
returns text
language plpgsql
set search_path = ''
as $$
declare
  c_maximo constant integer := 2000;
  v_ajenas  text[];
  v_huella  text;
begin
  if not public.inv_es_admin() then
    raise exception 'Solo un admin puede importar.' using errcode = '42501';
  end if;

  if p_filas is null or jsonb_typeof(p_filas) <> 'array' then
    raise exception 'Las filas tienen que venir como una lista.';
  end if;
  if jsonb_array_length(p_filas) = 0 then
    raise exception 'El archivo no tiene filas para importar.';
  end if;
  if jsonb_array_length(p_filas) > c_maximo then
    raise exception 'El archivo tiene % filas y el máximo es %: dividilo en partes.',
      jsonb_array_length(p_filas), c_maximo;
  end if;
  if exists (select 1 from jsonb_array_elements(p_filas) f where jsonb_typeof(f) <> 'object') then
    raise exception 'Cada fila tiene que ser un objeto con sus columnas.';
  end if;

  if p_estricto then
    select array_agg(distinct k order by k) into v_ajenas
      from jsonb_array_elements(p_filas) f, jsonb_object_keys(f) k
     where k <> 'fila' and k <> all (p_columnas);
    if v_ajenas is not null then
      raise exception 'Estas columnas no corresponden a esta importación: %. Usá la plantilla.',
        array_to_string(v_ajenas, ', ');
    end if;
  end if;

  -- Una importación por vez: dos clics seguidos no cargan lo mismo dos veces.
  perform pg_advisory_xact_lock(hashtext('inv_importar'));

  -- No depende del orden de las filas, de su número ni de las columnas vacías.
  select md5(string_agg(x.huella, '' order by x.huella)) into v_huella
    from (
      select md5(coalesce((
               select string_agg(c.key || '=' || btrim(c.value), '|' order by c.key)
                 from jsonb_each_text(f) c
                where c.key = any (p_columnas) and btrim(c.value) <> ''
             ), '')) as huella
        from jsonb_array_elements(p_filas) f
    ) x;
  return v_huella;
end;
$$;

-- Si ese contenido ya se cargó: cuándo, quién y con qué archivo. Si no, null.
create function public.inv_importar_repetido(p_tipo text, p_huella text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('fecha', i.created_at, 'archivo', i.archivo, 'nombre', p.nombre)
    from public.inv_importaciones i
    left join public.inv_perfiles p on p.user_id = i.creado_por
   where i.tipo = p_tipo and i.huella = p_huella
   order by i.created_at desc
   limit 1;
$$;

-- Artículo, ubicación y lugar de una fila, con todos los problemas juntos.
create function public.inv_importar_resolver(
  p_fila         jsonb,
  p_articulos    jsonb,
  p_ubicaciones  jsonb,
  p_lugares      jsonb,
  out articulo_id   uuid,
  out ubicacion_id  uuid,
  out lugar_id      uuid,
  out errores       text[]
)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_texto  text;
  v_id     text;
begin
  errores := '{}';

  v_texto := public.inv_importar_texto(p_fila, 'articulo');
  v_id    := p_articulos ->> public.inv_normalizar(v_texto);
  if v_texto is null then
    errores := array_append(errores, 'Falta el artículo.');
  elsif v_id is null then
    errores := array_append(errores, format('El artículo "%s" no está en el catálogo ni es un alias.', v_texto));
  elsif v_id = 'AMBIGUO' then
    errores := array_append(errores, format('El nombre "%s" corresponde a más de un artículo.', v_texto));
  else
    articulo_id := v_id::uuid;
  end if;

  v_texto := public.inv_importar_texto(p_fila, 'ubicacion');
  v_id    := p_ubicaciones ->> public.inv_normalizar(v_texto);
  if v_texto is null then
    errores := array_append(errores, 'Falta la ubicación.');
  elsif v_id is null then
    errores := array_append(errores, format('La ubicación "%s" no existe.', v_texto));
  elsif v_id = 'AMBIGUO' then
    errores := array_append(errores, format('El nombre "%s" corresponde a más de una ubicación.', v_texto));
  else
    ubicacion_id := v_id::uuid;
  end if;

  -- El lugar es opcional, y solo se puede buscar si se sabe la ubicación.
  v_texto := public.inv_importar_texto(p_fila, 'lugar');
  if v_texto is not null and ubicacion_id is not null then
    v_id := p_lugares ->> (ubicacion_id || '|' || public.inv_normalizar(v_texto));
    if v_id is null then
      errores := array_append(errores, format('El lugar "%s" no existe en esa ubicación.', v_texto));
    elsif v_id = 'AMBIGUO' then
      errores := array_append(errores, format('El nombre "%s" corresponde a más de un lugar de esa ubicación.', v_texto));
    else
      lugar_id := v_id::uuid;
    end if;
  end if;
end;
$$;

-- Lee las dos fechas de mantenimiento de una fila, con sus problemas.
create function public.inv_importar_fechas(
  p_fila  jsonb,
  out ult      date,
  out prox     date,
  out errores  text[]
)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_ult   text := public.inv_importar_texto(p_fila, 'fecha_ult_mant');
  v_prox  text := public.inv_importar_texto(p_fila, 'fecha_prox_mant');
begin
  errores := '{}';
  ult  := public.inv_importar_fecha(v_ult);
  prox := public.inv_importar_fecha(v_prox);
  if v_ult is not null and ult is null then
    errores := array_append(errores, format('La fecha del último mantenimiento no es válida: "%s". Se escribe DD/MM/AAAA.', v_ult));
  end if;
  if v_prox is not null and prox is null then
    errores := array_append(errores, format('La fecha del próximo mantenimiento no es válida: "%s". Se escribe DD/MM/AAAA.', v_prox));
  end if;
  if ult > public.inv_hoy() then
    errores := array_append(errores, format('La fecha del último mantenimiento (%s) no puede ser futura.', to_char(ult, 'DD/MM/YYYY')));
  end if;
  if prox < ult then
    errores := array_append(errores, 'El próximo mantenimiento no puede ser anterior al último.');
  end if;
end;
$$;

-- Cierre: decide si la carga queda o se deshace, y la anota.
-- El código INV00 es la señal para deshacer; la atrapa cada importación.
create function public.inv_importar_cerrar(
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
  select count(*) filter (where x ->> 'resultado' = 'nuevo'),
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

-- Lo que recibe la pantalla. Si no se cargó, los códigos asignados en la
-- simulación no se muestran: no quedaron reservados.
create function public.inv_importar_resumen(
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
    'nuevos',     count(*) filter (where x.r ->> 'resultado' = 'nuevo'),
    'existentes', count(*) filter (where x.r ->> 'resultado' = 'existente'),
    'avisos',     count(*) filter (where x.r ->> 'resultado' = 'aviso'),
    'errores',    count(*) filter (where x.r ->> 'resultado' = 'error'),
    'filas',      jsonb_agg(case when p_cargado then x.r else x.r - 'codigo_asignado' end order by x.orden)
  )
  from unnest(p_resultados) with ordinality x (r, orden);
$$;

-- ---------------------------------------------------------------------
-- 5. Alta de equipos en bloque
--    Las reglas del alta viven solo acá. La usan inv_equipo_alta (un
--    bloque de 1) y la importación. Interna: no revisa permisos, eso lo
--    hace quien la llama.
--    p_filas es una lista de objetos con "orden" (número de fila) y los
--    datos del equipo. Todo o nada:
--      - si alguna fila no cumple una regla, no guarda ninguna y devuelve
--        solo las filas con problemas, con sus errores;
--      - si todas cumplen, guarda equipos y movimientos, y devuelve el id y
--        el código de cada una (errores en null).
--    Los códigos siguen el orden de las filas. El contador de cada prefijo
--    sube una sola vez y queda bloqueado hasta el final, así dos altas a la
--    vez nunca repiten número.
--    Las fechas de mantenimiento y codigo_anterior solo los manda la
--    importación, que es la que valida las fechas. Con fechas, además del
--    ALTA queda un EDICION con el antes/después.
-- ---------------------------------------------------------------------
create function public.inv_equipos_alta_bloque(p_filas jsonb)
returns table (orden integer, equipo_id uuid, codigo text, errores text[])
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
begin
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
                  then 'El lugar está inactivo.' end
           ], null::text) as errores
      from jsonb_to_recordset(p_filas) as f (
             orden integer, articulo_id uuid, ubicacion_id uuid, lugar_id uuid,
             estado text, condicion text, metros numeric)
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

-- El alta de la app: mismo comportamiento que en la 06, ahora como un bloque de 1.
-- create or replace conserva los permisos. La migración 06 no se edita.
create or replace function public.inv_equipo_alta(
  p_articulo_id    uuid,
  p_ubicacion_id   uuid,
  p_condicion      text,
  p_lugar_id       uuid    default null,
  p_estado         text    default 'Disponible',
  p_fabricante     text    default null,
  p_numero_serie   text    default null,
  p_metros         numeric default null,
  p_notas          text    default null,
  p_observaciones  text    default null
)
returns public.inv_equipos
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_alta  record;
  v_eq    public.inv_equipos;
begin
  if not public.inv_puede_operar() then
    raise exception 'No tenés permiso para dar de alta equipos.' using errcode = '42501';
  end if;

  select * into v_alta
    from public.inv_equipos_alta_bloque(jsonb_build_array(jsonb_build_object(
      'orden', 1, 'articulo_id', p_articulo_id, 'ubicacion_id', p_ubicacion_id, 'lugar_id', p_lugar_id,
      'estado', p_estado, 'condicion', p_condicion, 'metros', p_metros, 'fabricante', p_fabricante,
      'numero_serie', p_numero_serie, 'notas', p_notas, 'observaciones', p_observaciones)));
  if v_alta.errores is not null then
    raise exception '%', v_alta.errores[1];
  end if;

  select * into v_eq from public.inv_equipos e where e.id = v_alta.equipo_id;
  return v_eq;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Ingreso de stock en bloque
--    Igual que el alta: las reglas viven solo acá, y la usan
--    inv_stock_ingreso (un bloque de 1) y la importación. Todo o nada.
-- ---------------------------------------------------------------------

-- Qué tiene de malo una cantidad, o null si está bien.
create function public.inv_stock_error_cantidad(
  p_cantidad  numeric,
  p_unidad    text,
  p_nombre    text
)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_cantidad is null
      then format('%s es obligatoria.', p_nombre)
    when p_cantidad <> round(p_cantidad, 2)
      then format('%s admite hasta 2 decimales.', p_nombre)
    when p_unidad = 'u' and p_cantidad <> trunc(p_cantidad)
      then format('%s tiene que ser un número entero: el artículo se cuenta por unidad.', p_nombre)
  end;
$$;

-- La de la 08 (la usan consumo, pérdida, ajuste y configurar), con la misma regla.
create or replace function public.inv_stock_validar_cantidad(
  p_cantidad  numeric,
  p_unidad    text,
  p_nombre    text
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_error text := public.inv_stock_error_cantidad(p_cantidad, p_unidad, p_nombre);
begin
  if v_error is not null then
    raise exception '%', v_error;
  end if;
end;
$$;

-- Devuelve la línea de cada fila y la cantidad que tenía antes. Las líneas que
-- no existen se crean en 0 y después se les suma, igual que en la 08.
create function public.inv_stock_ingreso_bloque(p_filas jsonb)
returns table (orden integer, stock_id uuid, antes numeric, errores text[])
language plpgsql
set search_path = ''
as $$
#variable_conflict use_column
begin
  -- Reglas. El orden importa: inv_stock_ingreso muestra el primer error.
  return query
  with revisadas as (
    select f.orden,
           array_remove(array[
             -- Artículo: tiene que existir, ser "por cantidad" y estar activo (con su familia).
             case when a.id is null
                  then 'El artículo no existe.'
                  when a.control <> 'cantidad'
                  then 'El artículo se controla por unidad: va como equipo, no en stock.'
                  when not a.activo or not fa.activo
                  then 'El artículo (o su familia) está inactivo.' end,
             coalesce(public.inv_stock_error_cantidad(f.cantidad, a.unidad_medida, 'La cantidad'),
                      case when f.cantidad <= 0 then 'La cantidad tiene que ser mayor que cero.' end),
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
                  then 'El lugar está inactivo.' end
           ], null::text) as errores
      from jsonb_to_recordset(p_filas) as f (
             orden integer, articulo_id uuid, ubicacion_id uuid, lugar_id uuid, cantidad numeric)
      left join public.inv_catalogo    a  on a.id  = f.articulo_id
      left join public.inv_familias    fa on fa.id = a.familia_id
      left join public.inv_ubicaciones u  on u.id  = f.ubicacion_id
      left join public.inv_lugares     l  on l.id  = f.lugar_id
  )
  select r.orden, null::uuid, null::numeric, r.errores
    from revisadas r
   where cardinality(r.errores) > 0
   order by r.orden;
  if found then
    return;
  end if;

  -- Una misma línea dos veces en el bloque sumaría una sola: quien llama lo tiene que evitar.
  if exists (
    select 1
      from jsonb_to_recordset(p_filas) as f (articulo_id uuid, ubicacion_id uuid, lugar_id uuid)
     group by f.articulo_id, f.ubicacion_id, f.lugar_id
    having count(*) > 1
  ) then
    raise exception 'Hay líneas de stock repetidas en el mismo ingreso.';
  end if;

  -- Crear las líneas que faltan (las que existen quedan igual). Siempre en el
  -- mismo orden, para que dos ingresos a la vez no se traben entre sí.
  insert into public.inv_stock (empresa, articulo_id, ubicacion_id, lugar_id, cantidad)
  select a.empresa, f.articulo_id, f.ubicacion_id, f.lugar_id, 0
    from jsonb_to_recordset(p_filas) as f (articulo_id uuid, ubicacion_id uuid, lugar_id uuid)
    join public.inv_catalogo a on a.id = f.articulo_id
   order by f.articulo_id, f.ubicacion_id, f.lugar_id
  on conflict do nothing;

  -- Sumar y registrar. El update bloquea cada línea y parte de su valor actual.
  return query
  with ingresadas as (
    update public.inv_stock s
       set cantidad = s.cantidad + f.cantidad
      from jsonb_to_recordset(p_filas) as f (
             orden integer, articulo_id uuid, ubicacion_id uuid, lugar_id uuid,
             cantidad numeric, observaciones text)
     where s.articulo_id  = f.articulo_id
       and s.ubicacion_id = f.ubicacion_id
       and s.lugar_id is not distinct from f.lugar_id
    returning f.orden, s.id, s.empresa, s.articulo_id, s.ubicacion_id, s.lugar_id,
              s.cantidad - f.cantidad as antes, f.cantidad as sumada, s.cantidad as despues, f.observaciones
  ), movimientos as (
    insert into public.inv_movimientos (empresa, tipo, articulo_id, cantidad, destino_id, cambios, observaciones)
    select i.empresa, 'INGRESO', i.articulo_id, i.sumada, i.ubicacion_id,
           jsonb_build_object('lugar_id', i.lugar_id,
                              'cantidad', jsonb_build_object('antes', i.antes, 'despues', i.despues)),
           nullif(btrim(i.observaciones), '')
      from ingresadas i
  )
  select i.orden, i.id, i.antes, null::text[]
    from ingresadas i
   order by i.orden;
end;
$$;

-- El ingreso de la app: mismo comportamiento que en la 08, ahora como un bloque de 1.
create or replace function public.inv_stock_ingreso(
  p_articulo_id    uuid,
  p_ubicacion_id   uuid,
  p_cantidad       numeric,
  p_lugar_id       uuid default null,
  p_observaciones  text default null
)
returns public.inv_stock
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ingreso  record;
  v_linea    public.inv_stock;
begin
  if not public.inv_puede_operar() then
    raise exception 'No tenés permiso para registrar ingresos de stock.' using errcode = '42501';
  end if;

  select * into v_ingreso
    from public.inv_stock_ingreso_bloque(jsonb_build_array(jsonb_build_object(
      'orden', 1, 'articulo_id', p_articulo_id, 'ubicacion_id', p_ubicacion_id, 'lugar_id', p_lugar_id,
      'cantidad', p_cantidad, 'observaciones', p_observaciones)));
  if v_ingreso.errores is not null then
    raise exception '%', v_ingreso.errores[1];
  end if;

  select * into v_linea from public.inv_stock s where s.id = v_ingreso.stock_id;
  return v_linea;
end;
$$;

-- ---------------------------------------------------------------------
-- 7. Importar equipos
--    Columnas: articulo, ubicacion, lugar, condicion, estado, fabricante,
--    numero_serie, metros, fecha_ult_mant, fecha_prox_mant, codigo_anterior, notas.
--    Obligatorias: articulo, ubicacion y condicion. Sin estado, Disponible.
--    Si viene solo el último mantenimiento, el próximo se calcula con la
--    frecuencia del catálogo.
--    Una fila con "codigo" es un equipo que ya existe (por ejemplo, de la
--    exportación): se rechaza para no duplicarlo.
-- ---------------------------------------------------------------------
create function public.inv_importar_equipos(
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
  v_archivo         text := coalesce(nullif(btrim(p_archivo), ''), '(sin nombre)');
  v_huella          text;
  v_repetido        jsonb;
  v_articulos       jsonb;
  v_ubicaciones     jsonb;
  v_lugares         jsonb;
  v_series          jsonb;                 -- series ya cargadas: "articulo|serie" → equipo
  v_series_archivo  jsonb := '{}';         -- series de este archivo → número de fila
  v_resultados      jsonb[] := '{}';
  v_cargado         boolean := false;
  r                 record;
  v_ids             record;
  v_fechas          record;
  v_art             record;
  v_errores         text[];
  v_texto           text;
  v_clave           text;
  v_estado          text;
  v_condicion       text;
  v_serie           text;
  v_metros          numeric;
  v_prox            date;
  v_alta            record;
  v_altas           jsonb[] := '{}';       -- filas bien leídas, para dar de alta en bloque
begin
  v_huella := public.inv_importar_preparar(p_filas, array[
    'codigo', 'articulo', 'ubicacion', 'lugar', 'condicion', 'estado', 'fabricante', 'numero_serie',
    'metros', 'fecha_ult_mant', 'fecha_prox_mant', 'codigo_anterior', 'notas'
  ], true);
  v_repetido    := public.inv_importar_repetido('equipos', v_huella);
  v_articulos   := public.inv_importar_mapa_articulos(c_empresa);
  v_ubicaciones := public.inv_importar_mapa_ubicaciones(c_empresa);
  v_lugares     := public.inv_importar_mapa_lugares(c_empresa);

  -- Incluye los dados de baja: un equipo que vuelve se revive, no se duplica.
  select coalesce(jsonb_object_agg(s.clave, s.equipo), '{}'::jsonb) into v_series
    from (
      select distinct on (1) e.articulo_id || '|' || public.inv_normalizar(e.numero_serie) as clave,
             jsonb_build_object('codigo', e.codigo, 'activo', e.activo) as equipo
        from public.inv_equipos e
       where e.empresa = c_empresa and e.numero_serie is not null
       order by 1, e.activo desc, e.codigo
    ) s;

  begin  -- todo lo de este bloque se deshace si es simulación o si hay errores
    for r in
      select t.f, case when jsonb_typeof(t.f -> 'fila') = 'number'
                       then (t.f ->> 'fila')::numeric::integer else t.orden::integer end as fila
        from jsonb_array_elements(p_filas) with ordinality t (f, orden)
       order by t.orden
    loop
      if public.inv_importar_texto(r.f, 'codigo') is not null then
        v_resultados := array_append(v_resultados, jsonb_build_object(
          'fila', r.fila, 'resultado', 'error', 'codigo', public.inv_importar_texto(r.f, 'codigo'),
          'mensaje', 'La fila tiene código: es un equipo que ya existe. Para completar sus fechas, usá la importación de fechas de mantenimiento.'));
        continue;
      end if;

      v_ids     := public.inv_importar_resolver(r.f, v_articulos, v_ubicaciones, v_lugares);
      v_errores := v_ids.errores;

      -- Serie: ¿ya está cargada, o repetida en el archivo?
      v_serie := public.inv_importar_texto(r.f, 'numero_serie');
      if v_serie is not null and v_ids.articulo_id is not null then
        v_clave := v_ids.articulo_id || '|' || public.inv_normalizar(v_serie);
        if v_series ? v_clave then
          v_resultados := array_append(v_resultados, jsonb_build_object(
            'fila', r.fila, 'resultado', 'existente', 'codigo', v_series -> v_clave ->> 'codigo',
            'mensaje', format('Ya existe un equipo de ese artículo con la serie %s%s.', v_serie,
              case when (v_series -> v_clave ->> 'activo')::boolean then '' else ' (dado de baja o perdido: se puede revivir)' end)));
          continue;
        end if;
        if v_series_archivo ? v_clave then
          v_errores := array_append(v_errores, format('La serie %s está repetida en el archivo (fila %s).',
            v_serie, v_series_archivo ->> v_clave));
        else
          v_series_archivo := v_series_archivo || jsonb_build_object(v_clave, r.fila);
        end if;
      end if;

      v_texto     := public.inv_importar_texto(r.f, 'condicion');
      v_condicion := case public.inv_normalizar(v_texto) when 'nuevo' then 'Nuevo' when 'usado' then 'Usado' end;
      if v_texto is null then
        v_errores := array_append(v_errores, 'Falta la condición (Nuevo o Usado).');
      elsif v_condicion is null then
        v_errores := array_append(v_errores, format('Condición no válida: "%s". Opciones: Nuevo, Usado.', v_texto));
      end if;

      v_texto  := coalesce(public.inv_importar_texto(r.f, 'estado'), 'Disponible');
      v_estado := case public.inv_normalizar(v_texto)
                    when 'disponible'        then 'Disponible'
                    when 'en uso'            then 'En uso'
                    when 'en reparacion'     then 'En reparación'
                    when 'fuera de servicio' then 'Fuera de servicio'
                  end;
      if v_estado is null then
        v_errores := array_append(v_errores,
          format('Estado no válido: "%s". Opciones: Disponible, En uso, En reparación, Fuera de servicio.', v_texto));
      end if;

      v_texto  := public.inv_importar_texto(r.f, 'metros');
      v_metros := public.inv_importar_numero(v_texto);
      if v_texto is not null and (v_metros is null or v_metros >= 100000000) then
        v_errores := array_append(v_errores,
          format('Los metros no son un número válido: "%s". Hasta 2 decimales, sin punto de miles.', v_texto));
      end if;

      v_fechas  := public.inv_importar_fechas(r.f);
      v_errores := v_errores || v_fechas.errores;
      v_prox    := v_fechas.prox;
      if v_ids.articulo_id is not null and (v_fechas.ult is not null or v_fechas.prox is not null) then
        select a.lleva_mantenimiento, a.frecuencia_mant_dias into v_art
          from public.inv_catalogo a where a.id = v_ids.articulo_id;
        if not v_art.lleva_mantenimiento then
          v_errores := array_append(v_errores, 'El artículo no lleva mantenimiento: las fechas van vacías.');
        end if;
        v_prox := coalesce(v_fechas.prox, v_fechas.ult + v_art.frecuencia_mant_dias);
      end if;

      if cardinality(v_errores) = 0 then
        v_resultados := array_append(v_resultados, jsonb_build_object(
          'fila', r.fila, 'resultado', 'nuevo', 'mensaje', null));
        v_altas := array_append(v_altas, jsonb_build_object(
          'orden',           cardinality(v_resultados),
          'articulo_id',     v_ids.articulo_id,
          'ubicacion_id',    v_ids.ubicacion_id,
          'lugar_id',        v_ids.lugar_id,
          'estado',          v_estado,
          'condicion',       v_condicion,
          'metros',          v_metros,
          'fabricante',      public.inv_importar_texto(r.f, 'fabricante'),
          'numero_serie',    v_serie,
          'notas',           public.inv_importar_texto(r.f, 'notas'),
          'observaciones',   'Importación: ' || v_archivo,
          'codigo_anterior', public.inv_importar_texto(r.f, 'codigo_anterior'),
          'fecha_ult_mant',  v_fechas.ult,
          'fecha_prox_mant', v_prox));
      else
        v_resultados := array_append(v_resultados, jsonb_build_object(
          'fila', r.fila, 'resultado', 'error', 'mensaje', array_to_string(v_errores, ' ')));
      end if;
    end loop;

    -- El alta en bloque devuelve los códigos o, si alguna fila no cumple las reglas, sus errores.
    for v_alta in select * from public.inv_equipos_alta_bloque(to_jsonb(v_altas)) loop
      v_resultados[v_alta.orden] := v_resultados[v_alta.orden]
        || case when v_alta.errores is null
                then jsonb_build_object('codigo_asignado', v_alta.codigo)
                else jsonb_build_object('resultado', 'error', 'mensaje', array_to_string(v_alta.errores, ' ')) end;
    end loop;

    perform public.inv_importar_cerrar('equipos', c_empresa, v_archivo, v_huella, v_repetido,
                                       v_resultados, p_cargar, p_repetir);
    v_cargado := true;
  exception when sqlstate 'INV00' then
    null;  -- simulación, errores o nada nuevo: se deshizo todo, también los contadores de códigos
  end;

  return public.inv_importar_resumen(v_resultados, v_cargado, v_repetido);
end;
$$;

-- ---------------------------------------------------------------------
-- 8. Importar stock
--    Columnas: articulo, ubicacion, lugar, cantidad, minimo, notas.
--    Obligatorias: articulo, ubicacion y cantidad (mayor que cero).
-- ---------------------------------------------------------------------
create function public.inv_importar_stock(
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
  v_archivo         text := coalesce(nullif(btrim(p_archivo), ''), '(sin nombre)');
  v_huella          text;
  v_repetido        jsonb;
  v_articulos       jsonb;
  v_ubicaciones     jsonb;
  v_lugares         jsonb;
  v_lineas          jsonb;                 -- líneas que ya existen: "articulo|ubicacion|lugar" → cantidad
  v_lineas_archivo  jsonb := '{}';         -- líneas de este archivo → número de fila
  v_resultados      jsonb[] := '{}';
  v_cargado         boolean := false;
  r                 record;
  v_ids             record;
  v_errores         text[];
  v_texto           text;
  v_clave           text;
  v_cantidad        numeric;
  v_minimo          numeric;
  v_ingresos        jsonb[] := '{}';       -- filas bien leídas, para ingresar en bloque
  v_lineas_nuevas   jsonb;                 -- lo que devolvió el ingreso en bloque
  v_ingreso         record;
begin
  v_huella := public.inv_importar_preparar(p_filas, array[
    'articulo', 'ubicacion', 'lugar', 'cantidad', 'minimo', 'notas'
  ], true);
  v_repetido    := public.inv_importar_repetido('stock', v_huella);
  v_articulos   := public.inv_importar_mapa_articulos(c_empresa);
  v_ubicaciones := public.inv_importar_mapa_ubicaciones(c_empresa);
  v_lugares     := public.inv_importar_mapa_lugares(c_empresa);

  select coalesce(jsonb_object_agg(
           s.articulo_id || '|' || s.ubicacion_id || '|' || coalesce(s.lugar_id::text, ''), s.cantidad), '{}'::jsonb)
    into v_lineas
    from public.inv_stock s where s.empresa = c_empresa;

  begin  -- todo lo de este bloque se deshace si es simulación o si hay errores
    for r in
      select t.f, case when jsonb_typeof(t.f -> 'fila') = 'number'
                       then (t.f ->> 'fila')::numeric::integer else t.orden::integer end as fila
        from jsonb_array_elements(p_filas) with ordinality t (f, orden)
       order by t.orden
    loop
      v_ids     := public.inv_importar_resolver(r.f, v_articulos, v_ubicaciones, v_lugares);
      v_errores := v_ids.errores;

      -- ¿La línea ya existe, o está repetida en el archivo?
      if cardinality(v_errores) = 0 then
        v_clave := v_ids.articulo_id || '|' || v_ids.ubicacion_id || '|' || coalesce(v_ids.lugar_id::text, '');
        if v_lineas ? v_clave then
          v_resultados := array_append(v_resultados, jsonb_build_object(
            'fila', r.fila, 'resultado', 'existente',
            'mensaje', format('Esa línea de stock ya existe (cantidad actual: %s). No se suma ni se cambia: para sumar, usá Ingreso.',
                              replace((v_lineas ->> v_clave)::numeric::text, '.', ','))));
          continue;
        end if;
        if v_lineas_archivo ? v_clave then
          v_errores := array_append(v_errores,
            format('El mismo artículo, ubicación y lugar está repetido en el archivo (fila %s): juntalos en una sola fila.',
                   v_lineas_archivo ->> v_clave));
        else
          v_lineas_archivo := v_lineas_archivo || jsonb_build_object(v_clave, r.fila);
        end if;
      end if;

      v_texto    := public.inv_importar_texto(r.f, 'cantidad');
      v_cantidad := public.inv_importar_numero(v_texto);
      if v_texto is null then
        v_errores := array_append(v_errores, 'Falta la cantidad.');
      elsif v_cantidad is null then
        v_errores := array_append(v_errores,
          format('La cantidad no es un número válido: "%s". Hasta 2 decimales, sin punto de miles.', v_texto));
      end if;

      v_texto  := public.inv_importar_texto(r.f, 'minimo');
      v_minimo := public.inv_importar_numero(v_texto);
      if v_texto is not null and v_minimo is null then
        v_errores := array_append(v_errores,
          format('El mínimo no es un número válido: "%s". Hasta 2 decimales, sin punto de miles.', v_texto));
      elsif v_minimo is not null and v_ids.articulo_id is not null then
        select public.inv_stock_error_cantidad(v_minimo, a.unidad_medida, 'El mínimo') into v_texto
          from public.inv_catalogo a where a.id = v_ids.articulo_id;
        if v_texto is not null then
          v_errores := array_append(v_errores, v_texto);
        end if;
      end if;

      if cardinality(v_errores) = 0 then
        v_resultados := array_append(v_resultados, jsonb_build_object(
          'fila', r.fila, 'resultado', 'nuevo', 'mensaje', null));
        v_ingresos := array_append(v_ingresos, jsonb_build_object(
          'orden',         cardinality(v_resultados),
          'articulo_id',   v_ids.articulo_id,
          'ubicacion_id',  v_ids.ubicacion_id,
          'lugar_id',      v_ids.lugar_id,
          'cantidad',      v_cantidad,
          'observaciones', 'Importación: ' || v_archivo,
          'minimo',        v_minimo,
          'notas',         public.inv_importar_texto(r.f, 'notas')));
      else
        v_resultados := array_append(v_resultados, jsonb_build_object(
          'fila', r.fila, 'resultado', 'error', 'mensaje', array_to_string(v_errores, ' ')));
      end if;
    end loop;

    select coalesce(jsonb_agg(to_jsonb(b)), '[]'::jsonb) into v_lineas_nuevas
      from public.inv_stock_ingreso_bloque(to_jsonb(v_ingresos)) b;

    for v_ingreso in
      select * from jsonb_to_recordset(v_lineas_nuevas) as b (orden integer, antes numeric, errores text[])
    loop
      if v_ingreso.errores is not null then
        v_resultados[v_ingreso.orden] := v_resultados[v_ingreso.orden]
          || jsonb_build_object('resultado', 'error', 'mensaje', array_to_string(v_ingreso.errores, ' '));
      elsif v_ingreso.antes <> 0 then
        -- Otra persona creó la línea mientras se importaba: se habría sumado a la suya.
        raise exception 'Alguien cargó una de estas líneas de stock mientras se importaba. Volvé a revisar el archivo.';
      end if;
    end loop;

    -- Mínimo y notas de las líneas recién creadas (no dejan movimiento, igual que Configurar).
    update public.inv_stock s
       set minimo = i.minimo, notas = i.notas
      from jsonb_to_recordset(v_lineas_nuevas) as b (orden integer, stock_id uuid)
      join jsonb_to_recordset(to_jsonb(v_ingresos)) as i (orden integer, minimo numeric, notas text)
        on i.orden = b.orden
     where s.id = b.stock_id and (i.minimo is not null or i.notas is not null);

    perform public.inv_importar_cerrar('stock', c_empresa, v_archivo, v_huella, v_repetido,
                                       v_resultados, p_cargar, p_repetir);
    v_cargado := true;
  exception when sqlstate 'INV00' then
    null;  -- simulación, errores o nada nuevo: se deshizo todo
  end;

  return public.inv_importar_resumen(v_resultados, v_cargado, v_repetido);
end;
$$;

-- ---------------------------------------------------------------------
-- 9. Fechas de mantenimiento de equipos que ya existen
--    Columnas: codigo, fecha_ult_mant, fecha_prox_mant. Las demás se ignoran,
--    así se puede volver a subir la exportación de equipos.
--    Solo completa lo vacío. "nuevo" acá quiere decir "fechas completadas".
--      - Sin fechas, o con las que ya tiene: se saltea.
--      - Con una fecha distinta de la cargada: aviso, y no se toca ese equipo.
--      - Dado de baja, perdido o en tránsito: aviso, y no se toca.
--    Si se completa solo el último, el próximo (si está vacío) se calcula con
--    la frecuencia del catálogo.
-- ---------------------------------------------------------------------
create function public.inv_importar_fechas_mant(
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
  v_archivo     text := coalesce(nullif(btrim(p_archivo), ''), '(sin nombre)');
  v_huella      text;
  v_repetido    jsonb;
  v_resultados  jsonb[] := '{}';
  v_cargado     boolean := false;
  r             record;
  v_fechas      record;
  v_eq          record;
  v_codigo      text;
  v_resultado   text;
  v_mensaje     text;
  v_ult         date;
  v_prox        date;
  v_cambios     jsonb;
begin
  v_huella   := public.inv_importar_preparar(p_filas, array['codigo', 'fecha_ult_mant', 'fecha_prox_mant'], false);
  v_repetido := public.inv_importar_repetido('fechas_mant', v_huella);

  begin  -- todo lo de este bloque se deshace si es simulación o si hay errores
    for r in
      select t.f, case when jsonb_typeof(t.f -> 'fila') = 'number'
                       then (t.f ->> 'fila')::numeric::integer else t.orden::integer end as fila
        from jsonb_array_elements(p_filas) with ordinality t (f, orden)
       order by t.orden
    loop
      v_codigo    := upper(public.inv_importar_texto(r.f, 'codigo'));
      v_fechas    := public.inv_importar_fechas(r.f);
      v_resultado := 'error';
      v_mensaje   := null;

      select e.id, e.empresa, e.codigo, e.activo, e.remito_en_transito_id, e.fecha_ult_mant, e.fecha_prox_mant,
             a.lleva_mantenimiento, a.frecuencia_mant_dias
        into v_eq
        from public.inv_equipos e
        join public.inv_catalogo a on a.id = e.articulo_id
       where e.codigo = v_codigo and e.empresa = c_empresa
         for update of e;

      if v_codigo is null then
        v_mensaje := 'Falta el código del equipo.';
      elsif v_eq.id is null then
        v_mensaje := format('No existe ningún equipo con el código %s.', v_codigo);
      elsif cardinality(v_fechas.errores) > 0 then
        v_mensaje := array_to_string(v_fechas.errores, ' ');
      elsif v_fechas.ult is null and v_fechas.prox is null then
        v_resultado := 'existente';
        v_mensaje   := 'Sin fechas para completar.';
      elsif v_fechas.ult <> v_eq.fecha_ult_mant then
        v_resultado := 'aviso';
        v_mensaje   := format('Ya tiene cargado otro último mantenimiento (%s): no se cambió nada.', to_char(v_eq.fecha_ult_mant, 'DD/MM/YYYY'));
      elsif v_fechas.prox <> v_eq.fecha_prox_mant then
        v_resultado := 'aviso';
        v_mensaje   := format('Ya tiene cargado otro próximo mantenimiento (%s): no se cambió nada.', to_char(v_eq.fecha_prox_mant, 'DD/MM/YYYY'));
      elsif (v_fechas.ult is null or v_eq.fecha_ult_mant is not null)
        and (v_fechas.prox is null or v_eq.fecha_prox_mant is not null) then
        v_resultado := 'existente';
        v_mensaje   := 'Ya tenía esas fechas.';
      elsif not v_eq.activo then
        v_resultado := 'aviso';
        v_mensaje   := 'El equipo está dado de baja o perdido: no se completaron las fechas.';
      elsif v_eq.remito_en_transito_id is not null then
        v_resultado := 'aviso';
        v_mensaje   := 'El equipo está en tránsito: no se completaron las fechas.';
      elsif not v_eq.lleva_mantenimiento then
        v_mensaje := 'El artículo no lleva mantenimiento: las fechas van vacías.';
      elsif v_fechas.ult > v_eq.fecha_prox_mant then
        v_resultado := 'aviso';
        v_mensaje   := format('El próximo mantenimiento cargado (%s) es anterior al último del archivo: no se cambió nada. Registrá ese mantenimiento desde la ficha.',
                              to_char(v_eq.fecha_prox_mant, 'DD/MM/YYYY'));
      elsif v_fechas.prox < v_eq.fecha_ult_mant then
        v_mensaje := format('El próximo mantenimiento no puede ser anterior al último (%s).', to_char(v_eq.fecha_ult_mant, 'DD/MM/YYYY'));
      else
        v_ult  := coalesce(v_eq.fecha_ult_mant, v_fechas.ult);
        v_prox := coalesce(v_eq.fecha_prox_mant, v_fechas.prox, v_fechas.ult + v_eq.frecuencia_mant_dias);

        v_cambios := '{}'::jsonb;
        if v_ult is distinct from v_eq.fecha_ult_mant then
          v_cambios := v_cambios || jsonb_build_object('fecha_ult_mant', jsonb_build_object('antes', v_eq.fecha_ult_mant, 'despues', v_ult));
        end if;
        if v_prox is distinct from v_eq.fecha_prox_mant then
          v_cambios := v_cambios || jsonb_build_object('fecha_prox_mant', jsonb_build_object('antes', v_eq.fecha_prox_mant, 'despues', v_prox));
        end if;

        update public.inv_equipos e
           set fecha_ult_mant = v_ult, fecha_prox_mant = v_prox
         where e.id = v_eq.id;

        insert into public.inv_movimientos (empresa, tipo, equipo_id, cambios, observaciones)
        values (v_eq.empresa, 'EDICION', v_eq.id, v_cambios, 'Importación: ' || v_archivo);

        v_resultado := 'nuevo';
        v_mensaje   := format('Último: %s. Próximo: %s.',
                              coalesce(to_char(v_ult, 'DD/MM/YYYY'), 'sin fecha'), to_char(v_prox, 'DD/MM/YYYY'));
      end if;

      v_resultados := array_append(v_resultados, jsonb_build_object(
        'fila', r.fila, 'resultado', v_resultado, 'mensaje', v_mensaje, 'codigo', v_codigo));
    end loop;

    perform public.inv_importar_cerrar('fechas_mant', c_empresa, v_archivo, v_huella, v_repetido,
                                       v_resultados, p_cargar, p_repetir);
    v_cargado := true;
  exception when sqlstate 'INV00' then
    null;  -- simulación, errores o nada nuevo: se deshizo todo
  end;

  return public.inv_importar_resumen(v_resultados, v_cargado, v_repetido);
end;
$$;

-- ---------------------------------------------------------------------
-- 10. Reseteo de datos: ahora también vacía el registro de importaciones
--    Mismo comportamiento que en la 10. Sin esto, al volver a cargar un
--    archivo después de un reseteo avisaría que ya se importó.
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
  delete from public.inv_importaciones;     get diagnostics n = row_count; tabla := 'inv_importaciones';     filas_borradas := n; return next;

  perform set_config('inv.reseteo', 'off', true);
end;
$$;

comment on function public.inv_resetear_datos(text) is
  'Borra los datos cargados, el historial, los remitos, los mantenimientos y el registro de importaciones, y reinicia contadores. Solo con inv_config.entorno = desarrollo.';

-- Igual que antes: nadie lo puede llamar por la API, solo el SQL Editor (rol postgres).
revoke execute on function public.inv_resetear_datos(text)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 11. Comentarios y permisos
-- ---------------------------------------------------------------------
comment on function public.inv_importar_equipos(jsonb, text, boolean, boolean) is
  'Importa equipos nuevos. Simula salvo p_cargar = true. Solo admin.';
comment on function public.inv_importar_stock(jsonb, text, boolean, boolean) is
  'Importa líneas de stock nuevas. Simula salvo p_cargar = true. Solo admin.';
comment on function public.inv_importar_fechas_mant(jsonb, text, boolean, boolean) is
  'Completa fechas de mantenimiento vacías, por código. Simula salvo p_cargar = true. Solo admin.';
comment on function public.inv_equipos_alta_bloque(jsonb) is
  'Interna: reglas y guardado del alta de equipos. La usan inv_equipo_alta y la importación.';
comment on function public.inv_stock_ingreso_bloque(jsonb) is
  'Interna: reglas y guardado del ingreso de stock. La usan inv_stock_ingreso y la importación.';
comment on function public.inv_normalizar(text) is
  'Interna: texto sin mayúsculas, acentos ni espacios de más, para comparar nombres.';

alter table public.inv_importaciones enable row level security;

revoke all on table public.inv_importaciones from public, anon, authenticated;

-- Solo el admin ve el registro. Las funciones del servidor insertan.
grant select on table public.inv_importaciones to authenticated;

create policy inv_importaciones_ver on public.inv_importaciones
  for select to authenticated using ((select public.inv_es_admin()));

revoke execute on function
  public.inv_importar_equipos(jsonb, text, boolean, boolean),
  public.inv_importar_stock(jsonb, text, boolean, boolean),
  public.inv_importar_fechas_mant(jsonb, text, boolean, boolean)
  from public, anon;

grant execute on function
  public.inv_importar_equipos(jsonb, text, boolean, boolean),
  public.inv_importar_stock(jsonb, text, boolean, boolean),
  public.inv_importar_fechas_mant(jsonb, text, boolean, boolean)
  to authenticated;

-- Las internas, nadie desde la API.
revoke execute on function
  public.inv_normalizar(text),
  public.inv_importar_texto(jsonb, text),
  public.inv_importar_numero(text),
  public.inv_importar_fecha(text),
  public.inv_importar_mapa_articulos(text),
  public.inv_importar_mapa_ubicaciones(text),
  public.inv_importar_mapa_lugares(text),
  public.inv_importar_preparar(jsonb, text[], boolean),
  public.inv_importar_repetido(text, text),
  public.inv_importar_resolver(jsonb, jsonb, jsonb, jsonb),
  public.inv_importar_fechas(jsonb),
  public.inv_importar_cerrar(text, text, text, text, jsonb, jsonb[], boolean, boolean),
  public.inv_importar_resumen(jsonb[], boolean, jsonb),
  public.inv_equipos_alta_bloque(jsonb),
  public.inv_stock_ingreso_bloque(jsonb),
  public.inv_stock_error_cantidad(numeric, text, text)
  from public, anon, authenticated;

commit;
