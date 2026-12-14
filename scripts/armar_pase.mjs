// Arma los SQL para pasar el inventario a la base compartida de Integra.
// Uso: npm run sql:pase
// Lee las migraciones y la última copia diaria de la base real (rama `copias` del repo de datos).
// Deja todo en ../datos-inventario/pase/copia-FECHA/, que es privado: lleva datos reales.
// No se conecta a ninguna base. La guía para correrlos es docs/pase-a-integra.md.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const raiz = join(import.meta.dirname, '..')
const datos = join(raiz, '..', 'datos-inventario')
const MAXIMO = 300 * 1024 // por archivo de datos, para que el SQL Editor lo acepte

const git = (...args) => execFileSync('git', ['-C', datos, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 })
const comilla = (texto) => `'${String(texto).replaceAll("'", "''")}'`

// En este orden ninguna tabla apunta a otra que todavía no se cargó.
const ORDEN = [
  'inv_ubicaciones', 'inv_lugares', 'inv_familias', 'inv_subtipos', 'inv_catalogo', 'inv_alias',
  'inv_importaciones', 'inv_contadores', 'inv_remito_contadores', 'inv_remitos', 'inv_equipos',
  'inv_stock', 'inv_remito_items', 'inv_mantenimientos', 'inv_movimientos',
]
// inv_perfiles: los roles se dan de nuevo con las cuentas de Integra. inv_config: ya no existe (migración 15).
const NO_PASAN = ['inv_perfiles', 'inv_config']
const AUTORES = ['creado_por', 'actualizado_por', 'cerrado_por']

// ---------------------------------------------------------------------
// Leer la copia
// ---------------------------------------------------------------------
git('fetch', '-q', 'respaldo', 'copias')
const fecha = git('log', '-1', '--format=%ad', '--date=format-local:%Y-%m-%d', 'FETCH_HEAD').trim()
const copia = git('show', 'FETCH_HEAD:inventario.sql').replaceAll('\r\n', '\n')
const totales = new Map(git('show', 'FETCH_HEAD:totales.txt').trim().split('\n').map((l) => l.trim().split('|')))

const columnas = {}
for (const [, tabla, cuerpo] of copia.matchAll(/^CREATE TABLE public\.(inv_\w+) \(\n([\s\S]*?)\n\);/gm)) {
  columnas[tabla] = cuerpo.split('\n').map((l) => l.trim()).filter((l) => !l.startsWith('CONSTRAINT')).map((l) => l.split(' ')[0])
}

// Separa las filas de un VALUES en sus valores, tal como están escritos.
function leerFilas(sql, desde) {
  const filas = []
  let i = desde
  for (;;) {
    while (/\s/.test(sql[i])) i++
    if (sql[i] !== '(') throw new Error(`Fila inesperada en la copia, posición ${i}`)
    const fila = []
    let inicio = ++i
    for (let dentro = false; ; i++) {
      const c = sql[i]
      if (c === undefined) throw new Error('La copia está cortada')
      if (c === "'") dentro = !dentro // una comilla doble ('') sale y vuelve a entrar
      else if (!dentro && (c === ',' || c === ')')) {
        fila.push(sql.slice(inicio, i).trim())
        inicio = i + 1
        if (c === ')') break
      }
    }
    filas.push(fila)
    const fin = sql[++i]
    i++
    if (fin === ';') return filas
    if (fin !== ',') throw new Error(`Separador inesperado en la copia, posición ${i}`)
  }
}

const filas = {}
for (const m of copia.matchAll(/^INSERT INTO public\.(\w+) VALUES\n/gm)) {
  (filas[m[1]] ??= []).push(...leerFilas(copia, m.index + m[0].length))
}

for (const tabla of Object.keys(columnas)) {
  if (!ORDEN.includes(tabla) && !NO_PASAN.includes(tabla)) throw new Error(`Tabla nueva sin ubicar en el orden: ${tabla}`)
  const hay = filas[tabla]?.length ?? 0
  if (hay !== Number(totales.get(tabla))) throw new Error(`${tabla}: leí ${hay} filas y la copia dice ${totales.get(tabla)}`)
  if (filas[tabla]?.some((f) => f.length !== columnas[tabla].length)) throw new Error(`${tabla}: una fila no tiene todas las columnas`)
}
const valores = (tabla, columna) => (filas[tabla] ?? []).map((f) => f[columnas[tabla].indexOf(columna)])

// ---------------------------------------------------------------------
// Cuentas que aparecen en el historial
// ---------------------------------------------------------------------
const cuentas = [...new Set(ORDEN.flatMap((t) => AUTORES.filter((c) => columnas[t].includes(c)).flatMap((c) => valores(t, c))))]
  .filter((v) => v !== 'NULL')
  .map((vieja) => {
    const fila = filas.inv_perfiles.find((f) => f[columnas.inv_perfiles.indexOf('user_id')] === vieja)
    if (!fila) throw new Error('Hay una cuenta en el historial que no tiene perfil')
    return { vieja, nombre: fila[columnas.inv_perfiles.indexOf('nombre')] }
  })

// ---------------------------------------------------------------------
// 1. Estructura: las migraciones, en una sola transacción
// ---------------------------------------------------------------------
const carpetaMigraciones = join(raiz, 'supabase', 'migrations')
const migraciones = readdirSync(carpetaMigraciones).filter((f) => /^\d+_.*\.sql$/.test(f))
  .sort((a, b) => parseInt(a, 10) - parseInt(b, 10))
if (migraciones.some((f, i) => parseInt(f, 10) !== i + 1)) throw new Error('Falta o se repite alguna migración')

// Cada migración abre y cierra su transacción; acá va una sola para todo.
function sinTransaccion(archivo) {
  const sql = readFileSync(join(carpetaMigraciones, archivo), 'utf8').replace(/^﻿/, '').replaceAll('\r\n', '\n')
  const abre = sql.match(/^begin;$/gm)?.length ?? 0
  const cierra = sql.match(/^commit;$/gm)?.length ?? 0
  if (abre !== cierra || abre > 1) throw new Error(`${archivo}: begin/commit inesperados`)
  return sql.replace(/^(begin|commit);$/gm, '')
}

// Qué objetos quedan al final, siguiendo las migraciones en orden. Lo usan la vuelta atrás y el control de la guía.
const quedan = { table: new Map(), view: new Map(), function: new Map(), policy: new Map() }
for (const sql of migraciones.map(sinTransaccion).map((x) => x.replace(/--.*$/gm, ''))) {
  for (const [, accion, tipo, resto] of sql.matchAll(/^\s*(create|drop) (?:or replace )?(table|view|function|policy) (?:if exists )?([\s\S]*?;)/gm)) {
    const nombres = accion === 'create' || tipo === 'policy'
      ? [resto.match(/^(?:public\.)?(inv_\w+)/)[1]]
      : [...resto.matchAll(/public\.(inv_\w+)/g)].map((m) => m[1])
    for (const n of nombres) {
      if (accion === 'drop') quedan[tipo].delete(n)
      else quedan[tipo].set(n, tipo === 'policy' ? resto.match(/on public\.(inv_\w+)/)[1] : /returns (setof )?public\.inv_/.test(resto))
    }
  }
}
const guia = readFileSync(join(raiz, 'docs', 'pase-a-integra.md'), 'utf8')
for (const [que, tipo] of [['tablas', 'table'], ['vistas', 'view'], ['funciones', 'function'], ['políticas de seguridad', 'policy']]) {
  if (!new RegExp(`'${que}', +${quedan[tipo].size},`).test(guia)) throw new Error(`El control 3.1 de la guía no dice ${quedan[tipo].size} ${que}`)
}
const enLaCopia = new Set([...copia.matchAll(/^CREATE FUNCTION public\.(inv_\w+)/gm)].map((m) => m[1]))
const copiaVieja = enLaCopia.size !== quedan.function.size || [...quedan.function.keys()].some((f) => !enLaCopia.has(f))

const titulo = (texto) => `-- =====================================================================
-- PASE DEL INVENTARIO A LA BASE COMPARTIDA DE INTEGRA
${texto.split('\n').map((l) => `-- ${l}`).join('\n')}
-- Generado por scripts/armar_pase.mjs con la copia del ${fecha}. No editar a mano.
-- =====================================================================
begin;
-- Si otra tarea está usando las cuentas, corta a los 10 segundos en vez de dejar a todos esperando.
set local lock_timeout = '10s';
`

// Objetos del inventario, sin importar el tipo. Lo usan los frenos y los controles.
const OBJETOS_INV = `(
    select c.relname::text as nombre from pg_catalog.pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relname like 'inv\\_%'
    union all
    select p.proname::text from pg_catalog.pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname like 'inv\\_%')`

const estructura = [
  titulo(`PASO 3 de la guía: crea las tablas, vistas y funciones. Todas empiezan con inv_.
Todo o nada: si algo falla, no queda nada creado.
No modifica ni borra nada de otros módulos: solo lee user_roles y apunta a las cuentas.`),
  `do $$
declare
  v_usado  text;
  v_mal    text;
begin
  select string_agg(o.nombre, ', ') into v_usado from ${OBJETOS_INV} o;
  if v_usado is not null then
    raise exception 'FRENO: ya existen objetos inv_ en esta base (%). No se cambió nada.', left(v_usado, 200);
  end if;

  if to_regclass('public.user_roles') is null then
    raise exception 'FRENO: no existe public.user_roles, así que esta no es la base compartida de Integra. No se cambió nada.';
  end if;

  select string_agg(e.columna, ', ') into v_mal
    from (values ('user_id', array['uuid']),
                 ('rol',     array['text', 'varchar']),
                 ('modulos', array['_text', '_varchar'])) e (columna, tipos)
   where not exists (
     select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = 'user_roles'
        and c.column_name = e.columna
        and (c.udt_name = any (e.tipos)
             or (e.columna = 'rol' and c.data_type = 'USER-DEFINED')));
  if v_mal is not null then
    raise exception 'FRENO: user_roles no es como se esperaba. Revisar: %. No se cambió nada.', v_mal;
  end if;
end $$;
`,
  ...migraciones.map(sinTransaccion),
  `
-- ---------------------------------------------------------------------
-- Control final: si algo quedó abierto, se deshace todo.
-- ---------------------------------------------------------------------
do $$
declare
  v_mal text;
begin
  select string_agg(c.relname, ', ') into v_mal
    from pg_catalog.pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relname like 'inv\\_%'
     and ((c.relkind = 'r' and not c.relrowsecurity)
          or (c.relkind in ('r', 'v')
              and (has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate')
                   or has_table_privilege('authenticated', c.oid, 'insert, update, delete, truncate'))));
  if v_mal is not null then
    raise exception 'Quedaron tablas o vistas abiertas: %. Se deshizo todo.', v_mal;
  end if;

  select string_agg(p.proname, ', ') into v_mal
    from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname like 'inv\\_%'
     and has_function_privilege('anon', p.oid, 'execute');
  if v_mal is not null then
    raise exception 'Quedaron funciones abiertas sin iniciar sesión: %. Se deshizo todo.', v_mal;
  end if;
end $$;

commit;

select 'PASO 3 LISTO: estructura creada' as resultado;
`,
].join('\n')

// ---------------------------------------------------------------------
// 2. Datos, en partes
// ---------------------------------------------------------------------
const nuevaDe = new Map(cuentas.map((c, i) => [c.vieja, `current_setting('pase.cuenta_${i + 1}')::uuid`]))
const bloques = []
for (const tabla of ORDEN) {
  const cols = columnas[tabla]
  const lista = (filas[tabla] ?? []).map((f) => `  (${f.map((v, i) => (AUTORES.includes(cols[i]) ? nuevaDe.get(v) ?? v : v)).join(', ')})`)
  for (let i = 0; i < lista.length; i += 50) {
    const sql = `insert into public.${tabla} (${cols.join(', ')}) values\n${lista.slice(i, i + 50).join(',\n')};\n`
    bloques.push({ sql, largo: Buffer.byteLength(sql) })
  }
}
const partes = [[]]
let lleno = 0
for (const b of bloques) {
  if (lleno + b.largo > MAXIMO && partes.at(-1).length) { partes.push([]); lleno = 0 }
  partes.at(-1).push(b.sql)
  lleno += b.largo
}

// Lo que tiene que haber al final: filas por tabla, equipos por estado y cantidad en stock.
const estados = {}
valores('inv_equipos', 'estado').forEach((e) => { estados[e] = (estados[e] ?? 0) + 1 })
const centavos = valores('inv_stock', 'cantidad').reduce((n, v) => n + Math.round(Number(v.replaceAll("'", '')) * 1000), 0)
const controles = [
  ...ORDEN.map((t) => [t, Number(totales.get(t)), `(select count(*) from public.${t})`]),
  ...Object.entries(estados).sort().map(([e, n]) => [`equipos: ${e.replaceAll("'", '')}`, n, `(select count(*) from public.inv_equipos where estado = ${e})`]),
  ['suma de cantidades en stock', centavos / 1000, '(select coalesce(sum(cantidad), 0) from public.inv_stock)'],
]
const tablaControles = controles.map(([que, espera, hay], i) => `  (${i + 1}, ${comilla(que)}, ${espera}::numeric, ${hay}::numeric)`).join(',\n')

const ponerCuentas = `select set_config('pase.cuenta_' || p.orden, p.nueva::text, true) from public.inv_pase_cuentas p;`
const archivosDatos = partes.map((sentencias, i) => {
  const n = i + 1
  const primera = n === 1
  const ultima = n === partes.length
  return [`2-datos-${n}-de-${partes.length}.sql`, [
    titulo(`PASO 4 de la guía: datos, parte ${n} de ${partes.length}. Solo escribe en tablas inv_.
Todo o nada: si algo falla, esta parte no deja nada cargado y se puede volver a correr.${primera ? `
LO ÚNICO PARA CAMBIAR es el mail que dice PONER-EL-MAIL-ACA.` : `
No hay nada para cambiar: la cuenta ya quedó elegida en la parte 1.`}`),
    primera ? `create temp table pase_mails (orden int, era text, mail text) on commit drop;
insert into pase_mails values
${cuentas.map((c, k) => `  (${k + 1}, 'cuenta ${k + 1}', 'PONER-EL-MAIL-ACA')`).join(',\n')};

do $$
declare
  v_mal text;
begin
  if to_regclass('public.inv_movimientos') is null then
    raise exception 'FRENO: falta la estructura (paso 3). No se cargó nada.';
  end if;
  if to_regclass('public.inv_pase_cuentas') is not null or exists (select 1 from public.inv_movimientos)
     or exists (select 1 from public.inv_equipos) or exists (select 1 from public.inv_catalogo)
     or exists (select 1 from public.inv_lugares) then
    raise exception 'FRENO: ya hay datos cargados. La parte 1 se corre una sola vez. No se cargó nada.';
  end if;
  select string_agg(m.mail, ', ') into v_mal
    from pase_mails m
   where (select count(*) from auth.users c where lower(c.email) = lower(trim(m.mail)) and c.deleted_at is null) <> 1;
  if v_mal is not null then
    raise exception 'FRENO: no hay una cuenta de Integra con el mail %. No se cargó nada.', v_mal;
  end if;
end $$;

-- Anotador del pase: qué cuenta nueva reemplaza a la vieja y qué partes ya se cargaron. Se borra solo en la última parte.
create table public.inv_pase_cuentas (orden int primary key, nueva uuid not null, partes int not null default 0);
alter table public.inv_pase_cuentas enable row level security;
revoke all on table public.inv_pase_cuentas from public, anon, authenticated;
insert into public.inv_pase_cuentas (orden, nueva)
select m.orden, c.id from pase_mails m join auth.users c on lower(c.email) = lower(trim(m.mail)) and c.deleted_at is null;
${ponerCuentas}

-- Las ubicaciones que crea la estructura se reemplazan por las reales.
delete from public.inv_ubicaciones;
` : `do $$
declare
  v_van int;
begin
  if to_regclass('public.inv_pase_cuentas') is null then
    raise exception 'FRENO: falta correr la parte 1, o los datos ya están completos. No se cargó nada.';
  end if;
  select max(p.partes) into v_van from public.inv_pase_cuentas p;
  if v_van <> ${n - 1} then
    raise exception 'FRENO: esta es la parte ${n} y la última cargada es la %. Sigue la parte %. No se cargó nada.', v_van, v_van + 1;
  end if;
end $$;
${ponerCuentas}
`,
    ...sentencias,
    ultima ? `-- Control: si un solo número no coincide con la copia, se deshace esta parte.
do $$
declare
  v_mal text;
begin
  select string_agg(format('%s: esperaba %s y hay %s', t.que, t.espera, t.hay), '; ') into v_mal
    from (values
${tablaControles}
    ) t (orden, que, espera, hay)
   where t.espera is distinct from t.hay;
  if v_mal is not null then
    raise exception 'Los totales no coinciden. %. Se deshizo esta parte.', v_mal;
  end if;
end $$;
drop table public.inv_pase_cuentas;
` : `update public.inv_pase_cuentas set partes = ${n};
`,
    `commit;

select '${ultima ? 'PASO 4 LISTO: datos completos y totales iguales a la copia' : `Parte ${n} de ${partes.length} cargada. Sigue la parte ${n + 1}`}' as resultado;
`].join('\n')]
})

// ---------------------------------------------------------------------
// 3. Control, solo lectura
// ---------------------------------------------------------------------
const control = `-- CONTROL DEL PASO 4 (solo lectura, se puede correr las veces que haga falta).
-- Generado con la copia del ${fecha}. La última columna tiene que decir "bien" en todas las filas.
select t.que, t.espera as esperado, t.hay as cargado,
       case when t.espera = t.hay then 'bien' else 'MAL' end as resultado
  from (values
${tablaControles}
  ) t (orden, que, espera, hay)
 order by t.orden;
`

// ---------------------------------------------------------------------
// Volver atrás
// ---------------------------------------------------------------------
const lista = (nombres) => nombres.map((n) => `  public.${n}`).join(',\n')
const vistas = [...quedan.view.keys()]
// Las funciones que devuelven filas de una tabla dependen de ella y van antes; de las demás dependen
// las tablas (triggers e índices) y van después.
const antes = [...quedan.function].filter(([, devuelveTabla]) => devuelveTabla).map(([f]) => f)
const despues = [...quedan.function].filter(([, devuelveTabla]) => !devuelveTabla).map(([f]) => f)
const USO = ['inv_movimientos', 'inv_remitos', 'inv_mantenimientos', 'inv_importaciones']

const deshacer = `${titulo(`VOLVER ATRÁS: borra SOLO el inventario nuevo, objeto por objeto y por su nombre.
Frena si el inventario nuevo ya se usó, para no perder trabajo.
No usa "cascade": si algo de otro módulo dependiera de estas tablas, da error y no borra nada.
Todo o nada. No toca las tablas viejas inventario_..., ni las cuentas, ni user_roles.`)}
do $$
declare
  v_tabla   text;
  v_espera  bigint;
  v_hay     bigint;
begin
  if to_regclass('public.inv_movimientos') is null then
    raise exception 'FRENO: en esta base no está el inventario nuevo. No hay nada para deshacer.';
  end if;
  if to_regprocedure('public.inv_acceso_integra(uuid)') is null or to_regclass('public.user_roles') is null then
    raise exception 'FRENO: esta no es la base compartida de Integra. No se borró nada.';
  end if;
  for v_tabla, v_espera in values ${USO.map((t) => `('${t}', ${totales.get(t)})`).join(', ')} loop
    execute format('select count(*) from public.%I', v_tabla) into v_hay;
    if v_hay > v_espera then
      raise exception 'FRENO: el inventario nuevo ya se usó (% tiene % filas y la carga eran %). No se borró nada.', v_tabla, v_hay, v_espera;
    end if;
  end loop;
end $$;

drop view
${lista(vistas)};

${[...quedan.policy].map(([p, tabla]) => `drop policy ${p} on public.${tabla};`).join('\n')}

drop function
${lista(antes)};

drop table if exists public.inv_pase_cuentas;
drop table
${lista([...quedan.table.keys()])};

drop function
${lista(despues)};

-- Si quedó algo con inv_, se cancela todo: es más seguro revisar que dejarlo a medias.
do $$
declare
  v_queda text;
begin
  select string_agg(o.nombre, ', ') into v_queda from ${OBJETOS_INV} o;
  if v_queda is not null then
    raise exception 'Quedaron objetos sin borrar: %. Se canceló todo.', left(v_queda, 300);
  end if;
end $$;

commit;

select 'LISTO: el inventario nuevo se sacó de la base' as resultado;
`

// ---------------------------------------------------------------------
const destino = join(datos, 'pase', `copia-${fecha}`)
mkdirSync(destino, { recursive: true })
const archivos = [['1-estructura.sql', estructura], ...archivosDatos, ['3-control.sql', control], ['deshacer.sql', deshacer]]
for (const [nombre, sql] of archivos) {
  writeFileSync(join(destino, nombre), sql)
  console.log(`${nombre.padEnd(22)} ${Math.round(Buffer.byteLength(sql) / 1024)} KB`)
}
copyFileSync(join(raiz, 'docs', 'pase-a-integra.md'), join(destino, 'GUIA.md'))
console.log(`GUIA.md\n\n${destino}\nCopia del ${fecha}: ${totales.get('inv_equipos')} equipos, ${totales.get('inv_movimientos')} movimientos, ${cuentas.length} cuenta(s) en el historial.`)
// Solo en pantalla: los archivos del paquete no llevan nombres de personas.
cuentas.forEach((c, k) => console.log(`cuenta ${k + 1}: ${c.nombre}`))
if (copiaVieja) console.log('\nOJO: la copia es anterior a las últimas migraciones. Sirve para ensayar; para el pase hay que correr una copia nueva.')
