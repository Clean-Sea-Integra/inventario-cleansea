// Une todas las migraciones en un solo SQL para crear desde cero la base de pruebas.
// Uso: npm run sql:pruebas   (opcional: -- 14, para llegar solo hasta esa migración)
// Deja supabase/pruebas/completo.sql, que no se sube: repite las migraciones.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const raiz = join(import.meta.dirname, '..', 'supabase')
const hasta = Number(process.argv[2] ?? Infinity)
const leer = (...ruta) => readFileSync(join(raiz, ...ruta), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')

const migraciones = readdirSync(join(raiz, 'migrations'))
  .filter((f) => /^\d+_.*\.sql$/.test(f) && parseInt(f, 10) <= hasta)
  .sort((a, b) => parseInt(a, 10) - parseInt(b, 10))

if (!migraciones.length || migraciones.some((f, i) => parseInt(f, 10) !== i + 1)) {
  throw new Error(`Falta o se repite alguna migración: ${migraciones.join(', ')}`)
}

// Cada migración abre y cierra su transacción. Acá va una sola para todo, así que se
// sacan esas dos líneas (los begin de las funciones no llevan punto y coma).
function sinTransaccion(archivo) {
  const sql = leer('migrations', archivo)
  const abre = sql.match(/^begin;$/gm)?.length ?? 0
  const cierra = sql.match(/^commit;$/gm)?.length ?? 0
  if (abre !== cierra || abre > 1) throw new Error(`${archivo}: begin/commit inesperados (${abre} y ${cierra}).`)
  return sql.replace(/^(begin|commit);$/gm, '')
}

const partes = [
  `-- =====================================================================
-- BASE DE PRUEBAS (inventario-pruebas): todo desde cero, en un solo paso.
-- Generado por scripts/armar_sql_pruebas.mjs. No editar a mano.
-- Migraciones: ${migraciones[0]} a ${migraciones.at(-1)}
-- Todo o nada: si algo falla, no queda nada creado.
-- =====================================================================
begin;

-- Freno: si ya hay tablas del inventario, no es una base nueva.
do $$
begin
  if exists (select 1 from pg_catalog.pg_class c
              where c.relnamespace = 'public'::regnamespace and c.relname like 'inv\\_%') then
    raise exception 'Esta base ya tiene el inventario: este archivo es solo para un proyecto nuevo. No se cambió nada.';
  end if;
end $$;
`,
  ...migraciones.map(sinTransaccion),
  leer('pruebas', 'solo_pruebas.sql'),
  `commit;

select 'Base de pruebas creada' as resultado,
       (select count(*) from pg_catalog.pg_class c
         where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'inv\\_%') as tablas,
       (select count(*) from pg_catalog.pg_class c
         where c.relnamespace = 'public'::regnamespace and c.relkind = 'v' and c.relname like 'inv\\_%') as vistas,
       (select count(*) from pg_catalog.pg_class c
         where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'inv\\_%'
           and not c.relrowsecurity) as tablas_sin_rls,
       (select count(*) from public.inv_ubicaciones) as ubicaciones;
`,
]

const salida = join(raiz, 'pruebas', 'completo.sql')
writeFileSync(salida, partes.join('\n'))
console.log(`${salida}\n${migraciones.length} migraciones, ${partes.join('\n').split('\n').length} líneas`)
