-- =====================================================================
-- 09 · Remitos (traslados entre ubicaciones)
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- Qué crea:
--   inv_puede_recibir()             receptor, operador o admin con perfil activo.
--   inv_remitos                     cabecera: número, origen, destino, estado, cierre.
--   inv_remito_items                equipos o líneas de stock que viajan, y lo recibido.
--   inv_remito_contadores           último número de remito por ubicación de origen.
--   inv_equipos.remito_en_transito_id   con valor = el equipo está "En tránsito".
--   inv_movimientos.remito_id       a qué remito pertenece cada movimiento.
--   inv_remito_emitir               emite el remito (equipos en tránsito, stock descontado).
--   inv_remito_confirmar            recepción, ítem por ítem, con lugar de destino opcional.
--   inv_remito_rechazar             el que recibe lo rechaza: todo vuelve al origen.
--   inv_remito_anular               el que emite lo anula: todo vuelve al origen.
--   inv_resetear_datos              (se reemplaza) ahora también vacía los remitos.
--
-- Criterios:
--   - Estados: Emitido → Recibido | Recibido con diferencias | Rechazado | Anulado.
--     Solo un remito Emitido se puede confirmar, rechazar o anular.
--   - Número CS-<código de la ubicación de origen>-NNN, con un contador por
--     ubicación que solo sube. Mínimo 3 dígitos y no se corta en 999: sigue
--     con 1000, 1001... El link de la app es /remitos/:numero (con login).
--   - Emitir (operador o admin): los equipos quedan en tránsito (siguen en el
--     origen hasta que se confirme) y el stock se descuenta de su línea en el
--     origen. Un TRASLADO_SALIDA por ítem.
--   - Confirmar (receptor, operador o admin): lo recibido pasa al destino con
--     un TRASLADO_ENTRADA. Entra sin lugar, o en el lugar de destino que se
--     elija para todo el remito (tiene que ser de la ubicación destino).
--     Lo que falta se registra como PERDIDA en ese momento, con motivo
--     obligatorio: el equipo queda perdido (se puede revivir si aparece) y el
--     stock faltante queda en el movimiento. Lo recibido nunca supera lo enviado.
--   - Rechazar (receptor, operador o admin) y anular (operador o admin), con
--     motivo obligatorio: los equipos salen de tránsito sin moverse y el
--     stock vuelve a su línea de origen, con un TRASLADO_ENTRADA en el origen.
--   - Un equipo en tránsito no se puede tocar (editar, estado, baja, pérdida,
--     revivir): lo bloquea un trigger. Solo las funciones de remitos lo mueven.
--   - Los movimientos de stock siguen guardando en "cambios" el lugar de la
--     línea y la cantidad antes y después (igual que en la 08). La pérdida
--     de stock en tránsito no toca ninguna línea: guarda lo enviado y lo
--     recibido, {"cantidad": {"enviada": X, "recibida": Y}}.
--   - Para emitir, el destino tiene que estar activo; el origen puede estar
--     inactivo (para poder vaciarlo). Los artículos inactivos se pueden trasladar.
--   - Los remitos y sus ítems no se borran (salvo el reseteo de desarrollo).
--   - Todas las operaciones devuelven el remito actualizado.
--
-- Seguridad: SECURITY DEFINER (la app no tiene permiso de escritura en las
-- tablas); cada función verifica el rol antes de hacer nada. Solo
-- authenticated puede ejecutarlas, nunca anon. Las internas no se pueden
-- llamar desde la API.
-- Depende de 01 a 08.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Permiso para recibir
-- ---------------------------------------------------------------------
create function public.inv_puede_recibir()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.inv_perfiles
    where user_id = auth.uid() and activo and rol in ('receptor', 'operador', 'admin')
  );
$$;

comment on function public.inv_puede_recibir() is
  'true si el usuario actual tiene perfil activo de receptor, operador o admin.';

-- ---------------------------------------------------------------------
-- 2. Remitos
--    created_at es la fecha de emisión y creado_por, quién lo emitió.
--    cerrado_por y fecha_cierre: quién y cuándo lo confirmó, rechazó o anuló.
-- ---------------------------------------------------------------------
create table public.inv_remitos (
  id                    uuid primary key default gen_random_uuid(),
  empresa               text not null default 'cleansea'
                        check (empresa in ('cleansea', 'pl')),
  numero                text not null
                        check (numero ~ '^CS-[A-Z0-9]{2,6}-[0-9]{3,}$'),
  origen_id             uuid not null,
  destino_id            uuid not null,
  transportista         text,
  estado                text not null default 'Emitido'
                        check (estado in ('Emitido', 'Recibido', 'Recibido con diferencias',
                                          'Rechazado', 'Anulado')),
  observaciones         text,
  -- Cierre (confirmar, rechazar o anular).
  cerrado_por           uuid references auth.users (id) on delete restrict,
  fecha_cierre          timestamptz,
  -- Motivo de los faltantes, del rechazo o de la anulación.
  motivo                text,
  -- Lugar de destino elegido al confirmar (opcional, para todo el remito).
  lugar_destino_id      uuid,
  observaciones_cierre  text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  -- Restrict, igual que en el historial: quién emitió no se pierde.
  creado_por            uuid default auth.uid()
                        references auth.users (id) on delete restrict,

  unique (empresa, numero),
  foreign key (origen_id, empresa)
    references public.inv_ubicaciones (id, empresa) on delete restrict,
  foreign key (destino_id, empresa)
    references public.inv_ubicaciones (id, empresa) on delete restrict,
  -- El lugar de destino tiene que ser de la ubicación destino.
  foreign key (lugar_destino_id, destino_id)
    references public.inv_lugares (id, ubicacion_id) on delete restrict,

  constraint inv_remitos_origen_destino check (origen_id <> destino_id),
  -- Emitido: sin datos de cierre. Cerrado: con fecha de cierre.
  constraint inv_remitos_cierre check (
    (estado = 'Emitido' and cerrado_por is null and fecha_cierre is null and motivo is null
     and lugar_destino_id is null and observaciones_cierre is null)
    or (estado <> 'Emitido' and fecha_cierre is not null)
  ),
  -- Motivo obligatorio con faltantes, rechazo o anulación; sin motivo si llegó todo.
  constraint inv_remitos_motivo check (
    (estado in ('Recibido con diferencias', 'Rechazado', 'Anulado') and btrim(coalesce(motivo, '')) <> '')
    or (estado in ('Emitido', 'Recibido') and motivo is null)
  ),
  -- El lugar de destino solo existe si el remito se recibió.
  constraint inv_remitos_lugar check (
    lugar_destino_id is null or estado in ('Recibido', 'Recibido con diferencias')
  )
);

-- Pendientes (Emitido) por antigüedad, y listados por origen y destino.
create index inv_remitos_estado  on public.inv_remitos (estado, created_at);
create index inv_remitos_origen  on public.inv_remitos (origen_id, created_at desc);
create index inv_remitos_destino on public.inv_remitos (destino_id, created_at desc);

comment on table public.inv_remitos is
  'Remitos de traslado entre ubicaciones. Número CS-<origen>-NNN. Se operan solo con las funciones inv_remito_*.';

-- ---------------------------------------------------------------------
-- 3. Ítems del remito
--    Un equipo, o una línea de stock del origen con su cantidad.
--    Lo recibido se completa al confirmar: recibido (equipo) o
--    cantidad_recibida (stock). Rechazado o anulado, queda vacío.
-- ---------------------------------------------------------------------
create table public.inv_remito_items (
  id                 uuid primary key default gen_random_uuid(),
  empresa            text not null default 'cleansea'
                     check (empresa in ('cleansea', 'pl')),
  remito_id          uuid not null references public.inv_remitos (id) on delete restrict,
  equipo_id          uuid references public.inv_equipos (id) on delete restrict,
  -- Stock: la línea de origen (a donde vuelve si se rechaza o anula), el
  -- artículo y la cantidad enviada.
  stock_origen_id    uuid references public.inv_stock (id) on delete restrict,
  articulo_id        uuid,
  cantidad           numeric(12, 2),
  recibido           boolean,
  cantidad_recibida  numeric(12, 2),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  creado_por         uuid default auth.uid()
                     references auth.users (id) on delete restrict,

  foreign key (articulo_id, empresa)
    references public.inv_catalogo (id, empresa) on delete restrict,

  -- Equipo, o línea de stock con artículo y cantidad. Nunca los dos.
  constraint inv_remito_items_sujeto check (
    (equipo_id is not null and stock_origen_id is null and articulo_id is null
     and cantidad is null and cantidad_recibida is null)
    or (equipo_id is null and stock_origen_id is not null and articulo_id is not null
        and cantidad > 0 and recibido is null)
  ),
  -- Lo recibido nunca supera lo enviado.
  constraint inv_remito_items_recibido check (
    cantidad_recibida is null or (cantidad_recibida >= 0 and cantidad_recibida <= cantidad)
  ),
  -- Cada equipo o línea va una sola vez por remito.
  unique (remito_id, equipo_id),
  unique (remito_id, stock_origen_id)
);

-- Remitos en los que estuvo un equipo o un artículo.
create index inv_remito_items_equipo   on public.inv_remito_items (equipo_id);
create index inv_remito_items_articulo on public.inv_remito_items (articulo_id);

comment on table public.inv_remito_items is
  'Ítems de cada remito (equipo o línea de stock) y lo recibido.';

-- ---------------------------------------------------------------------
-- 4. Contador de remitos por ubicación de origen (solo sube)
-- ---------------------------------------------------------------------
create table public.inv_remito_contadores (
  id             uuid primary key default gen_random_uuid(),
  empresa        text not null default 'cleansea'
                 check (empresa in ('cleansea', 'pl')),
  ubicacion_id   uuid not null unique,
  ultimo_numero  integer not null default 0 check (ultimo_numero >= 0),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  creado_por     uuid default auth.uid()
                 references auth.users (id) on delete set null,
  foreign key (ubicacion_id, empresa)
    references public.inv_ubicaciones (id, empresa) on delete restrict
);

comment on table public.inv_remito_contadores is
  'Último número de remito usado por ubicación de origen. Solo sube (salvo el reseteo de desarrollo).';

create function public.inv_remito_contadores_solo_sube()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('inv.reseteo', true) = 'on' then
      return old;
    end if;
    raise exception 'Los contadores de remitos no se pueden borrar.';
  end if;
  if current_setting('inv.reseteo', true) = 'on' then
    return new;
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

create trigger inv_remito_contadores_solo_sube
  before update or delete on public.inv_remito_contadores
  for each row execute function public.inv_remito_contadores_solo_sube();

-- ---------------------------------------------------------------------
-- 5. Columnas nuevas en equipos e historial
--    (sin editar las migraciones 04 y 05)
-- ---------------------------------------------------------------------
alter table public.inv_equipos
  add column remito_en_transito_id uuid references public.inv_remitos (id) on delete restrict;

-- Un equipo inactivo no puede estar en tránsito.
alter table public.inv_equipos
  add constraint inv_equipos_transito_activo check (remito_en_transito_id is null or activo);

create index inv_equipos_remito_en_transito on public.inv_equipos (remito_en_transito_id)
  where remito_en_transito_id is not null;

comment on column public.inv_equipos.remito_en_transito_id is
  'Remito con el que el equipo está en tránsito. Vacío = no está en tránsito. Solo lo cambian las funciones de remitos.';

-- Agregar una columna no modifica las filas: el bloqueo del historial no se activa.
alter table public.inv_movimientos
  add column remito_id uuid references public.inv_remitos (id) on delete restrict;

create index inv_movimientos_remito on public.inv_movimientos (remito_id)
  where remito_id is not null;

comment on column public.inv_movimientos.remito_id is
  'Remito al que pertenece el movimiento (traslados y pérdidas en tránsito).';

-- ---------------------------------------------------------------------
-- 6. Bloqueos
-- ---------------------------------------------------------------------

-- 6.1 Un equipo en tránsito no se modifica. Las funciones de remitos
--     encienden inv.remito solo mientras trabajan (dentro de su transacción).
create function public.inv_equipos_en_transito()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_numero text;
begin
  if current_setting('inv.remito', true) = 'on' then
    return new;
  end if;
  if old.remito_en_transito_id is not null then
    select r.numero into v_numero from public.inv_remitos r where r.id = old.remito_en_transito_id;
    raise exception 'El equipo % está en tránsito con el remito %: no se puede modificar hasta que el remito se confirme, se rechace o se anule.',
      old.codigo, coalesce(v_numero, '(sin número)');
  end if;
  if new.remito_en_transito_id is not null then
    raise exception 'Solo un remito puede poner un equipo en tránsito (%).', old.codigo;
  end if;
  return new;
end;
$$;

create trigger inv_equipos_en_transito
  before update on public.inv_equipos
  for each row execute function public.inv_equipos_en_transito();

-- 6.2 Remitos e ítems no se borran: un remito se anula. Solo el reseteo de
--     desarrollo los puede borrar.
create function public.inv_remitos_sin_borrar()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and current_setting('inv.reseteo', true) = 'on' then
    return old;
  end if;
  raise exception 'Los remitos no se borran (operación %): un remito se anula.', tg_op;
end;
$$;

create trigger inv_remitos_sin_borrar
  before delete on public.inv_remitos
  for each row execute function public.inv_remitos_sin_borrar();
create trigger inv_remitos_sin_truncate
  before truncate on public.inv_remitos
  for each statement execute function public.inv_remitos_sin_borrar();
create trigger inv_remito_items_sin_borrar
  before delete on public.inv_remito_items
  for each row execute function public.inv_remitos_sin_borrar();
create trigger inv_remito_items_sin_truncate
  before truncate on public.inv_remito_items
  for each statement execute function public.inv_remitos_sin_borrar();

-- ---------------------------------------------------------------------
-- 7. Emitir
--    p_items es un array JSON. Cada ítem es uno de estos dos:
--      {"equipo_id": "<uuid>"}
--      {"stock_id": "<uuid de la línea en el origen>", "cantidad": 5}
--    Todos tienen que estar en el origen. Sin repetidos.
-- ---------------------------------------------------------------------
create function public.inv_remito_emitir(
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
  if p_origen_id = p_destino_id then
    raise exception 'El origen y el destino tienen que ser ubicaciones distintas.';
  end if;
  select u.empresa, u.codigo, u.activo into v_origen
    from public.inv_ubicaciones u where u.id = p_origen_id;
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
-- 8. Confirmar
--    p_recibidos (opcional) es un array JSON solo con los ítems que NO
--    llegaron completos; los que no vienen se toman como recibidos enteros:
--      {"item_id": "<uuid>", "recibido": false}            equipo que no llegó
--      {"item_id": "<uuid>", "cantidad_recibida": 3}       stock que llegó en parte
--    (también se acepta "recibido": true o la cantidad completa).
--    Si hay faltantes, el motivo es obligatorio; si no hay, no va motivo.
--    p_lugar_destino_id (opcional): lugar de la ubicación destino donde
--    entra todo; sin él, entra sin lugar.
-- ---------------------------------------------------------------------
create function public.inv_remito_confirmar(
  p_remito_id         uuid,
  p_recibidos         jsonb default null,
  p_motivo            text  default null,
  p_lugar_destino_id  uuid  default null,
  p_observaciones     text  default null
)
returns public.inv_remitos
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_remito     public.inv_remitos;
  v_lugar      record;
  v_item       jsonb;
  v_ajeno      text;
  v_faltantes  boolean := false;
  v_unidad     text;
  v_nombre     text;
  v_recibida   numeric;
  v_recibido   boolean;
  v_eq         public.inv_equipos;
  v_linea      public.inv_stock;
  v_antes      numeric;
  r            record;
begin
  if not public.inv_puede_recibir() then
    raise exception 'No tenés permiso para confirmar remitos.' using errcode = '42501';
  end if;

  select * into v_remito from public.inv_remitos where id = p_remito_id for update;
  if not found then
    raise exception 'El remito no existe.';
  end if;
  if v_remito.estado <> 'Emitido' then
    raise exception 'El remito % ya está %: no se puede confirmar.', v_remito.numero, v_remito.estado;
  end if;

  -- Lugar de destino (opcional): de la ubicación destino y activo.
  if p_lugar_destino_id is not null then
    select l.ubicacion_id, l.activo into v_lugar
      from public.inv_lugares l where l.id = p_lugar_destino_id;
    if not found or v_lugar.ubicacion_id <> v_remito.destino_id then
      raise exception 'El lugar no pertenece a la ubicación de destino del remito.';
    end if;
    if not v_lugar.activo then
      raise exception 'El lugar está inactivo.';
    end if;
  end if;

  -- Forma de p_recibidos.
  if p_recibidos is not null then
    if jsonb_typeof(p_recibidos) <> 'array' then
      raise exception 'Lo recibido tiene que venir como un array JSON.';
    end if;
    for v_item in select e from jsonb_array_elements(p_recibidos) e loop
      if jsonb_typeof(v_item) <> 'object'
         or jsonb_typeof(v_item -> 'item_id') is distinct from 'string' then
        raise exception 'Recibido no válido: %. Cada uno es {"item_id": ..., "recibido": true/false} o {"item_id": ..., "cantidad_recibida": N}.', v_item;
      end if;
      if exists (select 1 from jsonb_object_keys(v_item) k
                  where k not in ('item_id', 'recibido', 'cantidad_recibida')) then
        raise exception 'Recibido no válido: %. Cada uno es {"item_id": ..., "recibido": true/false} o {"item_id": ..., "cantidad_recibida": N}.', v_item;
      end if;
    end loop;

    select e ->> 'item_id' into v_ajeno
      from jsonb_array_elements(p_recibidos) e
     where not exists (select 1 from public.inv_remito_items i
                        where i.remito_id = v_remito.id and i.id::text = lower(e ->> 'item_id'))
     limit 1;
    if v_ajeno is not null then
      raise exception 'El ítem % no es de este remito.', v_ajeno;
    end if;

    if exists (select 1 from jsonb_array_elements(p_recibidos) e
                group by lower(e ->> 'item_id') having count(*) > 1) then
      raise exception 'Hay ítems repetidos en lo recibido.';
    end if;
  end if;

  -- Primera pasada: validar lo recibido de cada ítem y ver si hay faltantes.
  for r in
    select i.*, x.dato
      from public.inv_remito_items i
      left join lateral (
        select e as dato from jsonb_array_elements(coalesce(p_recibidos, '[]'::jsonb)) e
         where lower(e ->> 'item_id') = i.id::text
      ) x on true
     where i.remito_id = v_remito.id
  loop
    if r.equipo_id is not null then
      if r.dato is not null and (r.dato ? 'cantidad_recibida'
                                 or jsonb_typeof(r.dato -> 'recibido') is distinct from 'boolean') then
        raise exception 'Para un equipo va "recibido": true o false (ítem %).', r.id;
      end if;
      if r.dato is not null and not (r.dato ->> 'recibido')::boolean then
        v_faltantes := true;
      end if;
    else
      if r.dato is not null and (r.dato ? 'recibido'
                                 or jsonb_typeof(r.dato -> 'cantidad_recibida') is distinct from 'number') then
        raise exception 'Para el stock va "cantidad_recibida": un número (ítem %).', r.id;
      end if;
      if r.dato is not null then
        v_recibida := (r.dato ->> 'cantidad_recibida')::numeric;
        select a.nombre, a.unidad_medida into v_nombre, v_unidad
          from public.inv_catalogo a where a.id = r.articulo_id;
        perform public.inv_stock_validar_cantidad(v_recibida, v_unidad, 'La cantidad recibida de ' || v_nombre);
        if v_recibida < 0 then
          raise exception 'La cantidad recibida de % no puede ser negativa.', v_nombre;
        end if;
        if v_recibida > r.cantidad then
          raise exception 'Lo recibido de % (% %) no puede superar lo enviado (% %).', v_nombre,
            trim_scale(v_recibida), v_unidad, trim_scale(r.cantidad), v_unidad;
        end if;
        if v_recibida < r.cantidad then
          v_faltantes := true;
        end if;
      end if;
    end if;
  end loop;

  if v_faltantes and btrim(coalesce(p_motivo, '')) = '' then
    raise exception 'Hay faltantes: el motivo es obligatorio.';
  end if;
  if not v_faltantes and btrim(coalesce(p_motivo, '')) <> '' then
    raise exception 'No hay faltantes: el motivo es solo para faltantes (para otra cosa, usá observaciones).';
  end if;

  perform set_config('inv.remito', 'on', true);

  -- Segunda pasada: mover. Equipos en orden de id; stock en orden de artículo.
  for r in
    select i.*, x.dato
      from public.inv_remito_items i
      left join lateral (
        select e as dato from jsonb_array_elements(coalesce(p_recibidos, '[]'::jsonb)) e
         where lower(e ->> 'item_id') = i.id::text
      ) x on true
     where i.remito_id = v_remito.id
     order by i.equipo_id nulls last, i.articulo_id, i.id
  loop
    if r.equipo_id is not null then
      v_recibido := coalesce((r.dato ->> 'recibido')::boolean, true);

      select * into v_eq from public.inv_equipos where id = r.equipo_id for update;

      if v_recibido then
        update public.inv_equipos e
           set ubicacion_id          = v_remito.destino_id,
               lugar_id              = p_lugar_destino_id,
               remito_en_transito_id = null
         where e.id = v_eq.id;

        insert into public.inv_movimientos (empresa, tipo, equipo_id, origen_id, destino_id, cambios, remito_id)
        values (v_remito.empresa, 'TRASLADO_ENTRADA', v_eq.id, v_remito.origen_id, v_remito.destino_id,
                jsonb_build_object(
                  'ubicacion_id', jsonb_build_object('antes', v_eq.ubicacion_id, 'despues', v_remito.destino_id),
                  'lugar_id',     jsonb_build_object('antes', v_eq.lugar_id,     'despues', p_lugar_destino_id)),
                v_remito.id);
      else
        -- No llegó: queda perdido (en su última ubicación conocida, el origen).
        update public.inv_equipos e
           set remito_en_transito_id = null,
               activo                = false,
               fecha_baja            = now(),
               motivo_baja           = btrim(p_motivo),
               tipo_baja             = 'perdida'
         where e.id = v_eq.id;

        insert into public.inv_movimientos (empresa, tipo, equipo_id, origen_id, destino_id, motivo, remito_id)
        values (v_remito.empresa, 'PERDIDA', v_eq.id, v_remito.origen_id, v_remito.destino_id,
                btrim(p_motivo), v_remito.id);
      end if;

      update public.inv_remito_items i set recibido = v_recibido where i.id = r.id;
    else
      v_recibida := coalesce((r.dato ->> 'cantidad_recibida')::numeric, r.cantidad);

      if v_recibida > 0 then
        -- Entra a la línea del destino (artículo + destino + lugar); si no existe, se crea.
        insert into public.inv_stock (empresa, articulo_id, ubicacion_id, lugar_id, cantidad)
        values (v_remito.empresa, r.articulo_id, v_remito.destino_id, p_lugar_destino_id, 0)
        on conflict do nothing;

        select * into v_linea
          from public.inv_stock s
         where s.articulo_id  = r.articulo_id
           and s.ubicacion_id = v_remito.destino_id
           and s.lugar_id is not distinct from p_lugar_destino_id
           for update;

        v_antes := v_linea.cantidad;

        update public.inv_stock s set cantidad = s.cantidad + v_recibida
         where s.id = v_linea.id
        returning * into v_linea;

        insert into public.inv_movimientos (empresa, tipo, articulo_id, cantidad, origen_id, destino_id,
                                            cambios, remito_id)
        values (v_remito.empresa, 'TRASLADO_ENTRADA', r.articulo_id, v_recibida,
                v_remito.origen_id, v_remito.destino_id,
                jsonb_build_object('lugar_id', v_linea.lugar_id,
                                   'cantidad', jsonb_build_object('antes', v_antes, 'despues', v_linea.cantidad)),
                v_remito.id);
      end if;

      if v_recibida < r.cantidad then
        -- Lo que no llegó: pérdida. Ya se había descontado del origen al emitir.
        insert into public.inv_movimientos (empresa, tipo, articulo_id, cantidad, origen_id, destino_id,
                                            cambios, motivo, remito_id)
        values (v_remito.empresa, 'PERDIDA', r.articulo_id, r.cantidad - v_recibida,
                v_remito.origen_id, v_remito.destino_id,
                jsonb_build_object('cantidad', jsonb_build_object('enviada', r.cantidad, 'recibida', v_recibida)),
                btrim(p_motivo), v_remito.id);
      end if;

      update public.inv_remito_items i set cantidad_recibida = v_recibida where i.id = r.id;
    end if;
  end loop;

  update public.inv_remitos x
     set estado               = case when v_faltantes then 'Recibido con diferencias' else 'Recibido' end,
         cerrado_por          = auth.uid(),
         fecha_cierre         = now(),
         motivo               = case when v_faltantes then btrim(p_motivo) end,
         lugar_destino_id     = p_lugar_destino_id,
         observaciones_cierre = nullif(btrim(p_observaciones), '')
   where x.id = v_remito.id
  returning * into v_remito;

  perform set_config('inv.remito', 'off', true);

  return v_remito;
end;
$$;

-- ---------------------------------------------------------------------
-- 9. Rechazar y anular
--    Las dos devuelven todo al origen: los equipos salen de tránsito (nunca
--    se movieron) y el stock vuelve a su línea de origen. Cada ítem deja un
--    TRASLADO_ENTRADA con destino en el origen y el motivo. Comparten una
--    función interna que la app no puede llamar.
-- ---------------------------------------------------------------------
create function public.inv_remito_devolver(
  p_remito_id      uuid,
  p_estado         text,
  p_motivo         text,
  p_observaciones  text
)
returns public.inv_remitos
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_remito  public.inv_remitos;
  v_accion  text;
  v_linea   public.inv_stock;
  v_antes   numeric;
  r         record;
begin
  if p_estado is null or p_estado not in ('Rechazado', 'Anulado') then
    raise exception 'Estado de devolución no válido.';
  end if;
  v_accion := case p_estado when 'Rechazado' then 'rechazar' else 'anular' end;

  if p_estado = 'Rechazado' and not public.inv_puede_recibir() then
    raise exception 'No tenés permiso para rechazar remitos.' using errcode = '42501';
  end if;
  if p_estado = 'Anulado' and not public.inv_puede_operar() then
    raise exception 'No tenés permiso para anular remitos.' using errcode = '42501';
  end if;
  if btrim(coalesce(p_motivo, '')) = '' then
    raise exception 'El motivo es obligatorio.';
  end if;

  select * into v_remito from public.inv_remitos where id = p_remito_id for update;
  if not found then
    raise exception 'El remito no existe.';
  end if;
  if v_remito.estado <> 'Emitido' then
    raise exception 'El remito % ya está %: no se puede %.', v_remito.numero, v_remito.estado, v_accion;
  end if;

  perform set_config('inv.remito', 'on', true);

  -- Equipos: salen de tránsito; ubicación y lugar no cambiaron.
  for r in
    select i.equipo_id from public.inv_remito_items i
     where i.remito_id = v_remito.id and i.equipo_id is not null
     order by i.equipo_id
  loop
    perform 1 from public.inv_equipos where id = r.equipo_id for update;

    update public.inv_equipos e set remito_en_transito_id = null where e.id = r.equipo_id;

    insert into public.inv_movimientos (empresa, tipo, equipo_id, destino_id, motivo, observaciones, remito_id)
    values (v_remito.empresa, 'TRASLADO_ENTRADA', r.equipo_id, v_remito.origen_id, btrim(p_motivo),
            'Vuelve al origen: remito ' || lower(p_estado), v_remito.id);
  end loop;

  -- Stock: vuelve a su línea de origen.
  for r in
    select i.stock_origen_id, i.cantidad from public.inv_remito_items i
     where i.remito_id = v_remito.id and i.stock_origen_id is not null
     order by i.stock_origen_id
  loop
    select * into v_linea from public.inv_stock where id = r.stock_origen_id for update;
    v_antes := v_linea.cantidad;

    update public.inv_stock s set cantidad = s.cantidad + r.cantidad
     where s.id = v_linea.id
    returning * into v_linea;

    insert into public.inv_movimientos (empresa, tipo, articulo_id, cantidad, destino_id,
                                        cambios, motivo, observaciones, remito_id)
    values (v_remito.empresa, 'TRASLADO_ENTRADA', v_linea.articulo_id, r.cantidad, v_remito.origen_id,
            jsonb_build_object('lugar_id', v_linea.lugar_id,
                               'cantidad', jsonb_build_object('antes', v_antes, 'despues', v_linea.cantidad)),
            btrim(p_motivo), 'Vuelve al origen: remito ' || lower(p_estado), v_remito.id);
  end loop;

  update public.inv_remitos x
     set estado               = p_estado,
         cerrado_por          = auth.uid(),
         fecha_cierre         = now(),
         motivo               = btrim(p_motivo),
         observaciones_cierre = nullif(btrim(p_observaciones), '')
   where x.id = v_remito.id
  returning * into v_remito;

  perform set_config('inv.remito', 'off', true);

  return v_remito;
end;
$$;

create function public.inv_remito_rechazar(
  p_remito_id      uuid,
  p_motivo         text,
  p_observaciones  text default null
)
returns public.inv_remitos
language sql
security definer
set search_path = ''
as $$
  select * from public.inv_remito_devolver(p_remito_id, 'Rechazado', p_motivo, p_observaciones);
$$;

create function public.inv_remito_anular(
  p_remito_id      uuid,
  p_motivo         text,
  p_observaciones  text default null
)
returns public.inv_remitos
language sql
security definer
set search_path = ''
as $$
  select * from public.inv_remito_devolver(p_remito_id, 'Anulado', p_motivo, p_observaciones);
$$;

-- ---------------------------------------------------------------------
-- 10. Reseteo de datos: ahora también vacía los remitos
--     Igual que en la 05, más remitos, ítems y su contador. El orden
--     respeta las referencias: historial, ítems, stock, equipos, remitos.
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

  -- Habilita el borrado de contadores, movimientos y remitos solo dentro de esta transacción.
  perform set_config('inv.reseteo', 'on', true);

  delete from public.inv_movimientos;       get diagnostics n = row_count; tabla := 'inv_movimientos';       filas_borradas := n; return next;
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
  'Borra los datos cargados, el historial y los remitos, y reinicia contadores. Solo con inv_config.entorno = desarrollo.';

-- Igual que en la 04 y la 05: nadie lo puede llamar por la API, solo el SQL Editor (rol postgres).
revoke execute on function public.inv_resetear_datos(text)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 11. updated_at automático
-- ---------------------------------------------------------------------
create trigger inv_remitos_updated_at before update on public.inv_remitos
  for each row execute function public.inv_set_updated_at();
create trigger inv_remito_items_updated_at before update on public.inv_remito_items
  for each row execute function public.inv_set_updated_at();
create trigger inv_remito_contadores_updated_at before update on public.inv_remito_contadores
  for each row execute function public.inv_set_updated_at();

-- ---------------------------------------------------------------------
-- 12. Comentarios y permisos
-- ---------------------------------------------------------------------
comment on function public.inv_remito_emitir(uuid, uuid, jsonb, text, text) is
  'Emite un remito: equipos en tránsito y stock descontado del origen. Operador o admin.';
comment on function public.inv_remito_confirmar(uuid, jsonb, text, uuid, text) is
  'Confirma un remito ítem por ítem; faltantes como pérdida con motivo. Receptor, operador o admin.';
comment on function public.inv_remito_devolver(uuid, text, text, text) is
  'Interna: la usan inv_remito_rechazar e inv_remito_anular. La app no la puede llamar.';
comment on function public.inv_remito_rechazar(uuid, text, text) is
  'Rechaza un remito con motivo: todo vuelve al origen. Receptor, operador o admin.';
comment on function public.inv_remito_anular(uuid, text, text) is
  'Anula un remito con motivo: todo vuelve al origen. Operador o admin.';

alter table public.inv_remitos           enable row level security;
alter table public.inv_remito_items      enable row level security;
alter table public.inv_remito_contadores enable row level security;

revoke all on table
  public.inv_remitos, public.inv_remito_items, public.inv_remito_contadores
  from public, anon, authenticated;

-- Remitos e ítems: solo lectura para usuarios con perfil.
grant select on table public.inv_remitos, public.inv_remito_items to authenticated;

create policy inv_remitos_ver on public.inv_remitos
  for select to authenticated using ((select public.inv_puede_ver()));
create policy inv_remito_items_ver on public.inv_remito_items
  for select to authenticated using ((select public.inv_puede_ver()));

-- Contador de remitos: sin acceso desde la app (sin grants ni políticas).

revoke execute on function
  public.inv_puede_recibir(),
  public.inv_remito_emitir(uuid, uuid, jsonb, text, text),
  public.inv_remito_confirmar(uuid, jsonb, text, uuid, text),
  public.inv_remito_rechazar(uuid, text, text),
  public.inv_remito_anular(uuid, text, text)
  from public, anon;

grant execute on function
  public.inv_puede_recibir(),
  public.inv_remito_emitir(uuid, uuid, jsonb, text, text),
  public.inv_remito_confirmar(uuid, jsonb, text, uuid, text),
  public.inv_remito_rechazar(uuid, text, text),
  public.inv_remito_anular(uuid, text, text)
  to authenticated;

-- Las internas y las de trigger, nadie desde la API.
revoke execute on function
  public.inv_remito_devolver(uuid, text, text, text),
  public.inv_remito_contadores_solo_sube(),
  public.inv_equipos_en_transito(),
  public.inv_remitos_sin_borrar()
  from public, anon, authenticated;

commit;
