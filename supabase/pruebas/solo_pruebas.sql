-- =====================================================================
-- Solo para la base de pruebas (inventario-pruebas). NUNCA en la real.
-- No es una migración: scripts/armar_sql_pruebas.mjs la suma al final del
-- archivo único que crea la base de pruebas.
--
-- Qué crea:
--   inv_pruebas_resetear('BORRAR TODO')
--     Vacía todas las tablas inv_ menos inv_perfiles e inv_config, también las
--     ubicaciones. Después se cargan los 4 Excel desde la pantalla Importar.
--     Las tablas que sumen las migraciones nuevas quedan incluidas solas.
--
-- Que la función exista es, además, la marca de que esta es la base de pruebas:
-- todo SQL de prueba empieza controlándolo, así en la base real se corta solo.
-- =====================================================================

create function public.inv_pruebas_resetear(p_confirmacion text)
returns table (tabla text, filas_borradas bigint)
language plpgsql
set search_path = ''
as $$
declare
  v_tablas  text[];
  v_lista   text;
begin
  if p_confirmacion is distinct from 'BORRAR TODO' then
    raise exception 'Para resetear hay que pasar exactamente el texto: BORRAR TODO';
  end if;

  select array_agg(c.relname::text order by c.relname),
         string_agg(format('public.%I', c.relname), ', ')
    into v_tablas, v_lista
    from pg_catalog.pg_class c
   where c.relnamespace = 'public'::regnamespace
     and c.relkind = 'r'
     and c.relname like 'inv\_%'
     and c.relname not in ('inv_perfiles', 'inv_config');

  foreach tabla in array v_tablas loop
    execute format('select count(*) from public.%I', tabla) into filas_borradas;
    return next;
  end loop;

  -- Los candados de historial, remitos y contadores se apagan solo para este
  -- vaciado. Si algo falla, se deshace todo y quedan prendidos.
  foreach tabla in array v_tablas loop
    execute format('alter table public.%I disable trigger user', tabla);
  end loop;
  execute 'truncate table ' || v_lista;
  foreach tabla in array v_tablas loop
    execute format('alter table public.%I enable trigger user', tabla);
  end loop;
end;
$$;

comment on function public.inv_pruebas_resetear(text) is
  'SOLO base de pruebas: vacía el inventario y conserva los perfiles. No existe en la base real.';

-- Nadie la puede llamar por la API: solo el SQL Editor.
revoke execute on function public.inv_pruebas_resetear(text)
  from public, anon, authenticated, service_role;
