-- =====================================================================
-- 06 · Operaciones de equipos
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- Qué crea:
--   inv_equipos.tipo_baja       baja | perdida (solo en equipos inactivos), para filtrar.
--   inv_equipo_alta             alta con código nuevo CS-XXX-NNNN.
--   inv_equipo_editar           cambia datos del equipo, guardando antes/después.
--   inv_equipo_cambiar_estado   Disponible / En uso / En reparación / Fuera de servicio.
--   inv_equipo_baja             baja lógica con motivo.
--   inv_equipo_perdida          pérdida con motivo (queda inactivo, igual que la baja).
--   inv_equipo_revivir          vuelve a activar un equipo dado de baja o perdido (solo admin).
--
-- Criterios:
--   - Cada operación, en una sola transacción: valida el permiso, bloquea el
--     equipo mientras opera, cambia el dato y registra el movimiento.
--   - Operador y admin pueden todo; revivir es solo admin.
--   - Un equipo inactivo no se edita ni cambia de estado: primero se revive.
--   - El código no cambia nunca, aunque cambie el artículo o la familia.
--   - La ubicación no se cambia acá (eso es un traslado, migración 09). El lugar
--     dentro de la misma ubicación sí, como EDICION.
--   - Las fechas de mantenimiento no se tocan acá (migración 10).
--   - Todas devuelven el equipo ya actualizado.
--
-- Seguridad: SECURITY DEFINER (la app no tiene permiso de escritura en las
-- tablas); cada función verifica el rol antes de hacer nada. Solo
-- authenticated puede ejecutarlas, nunca anon.
-- Depende de 01 a 05.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Tipo de baja
--    Los equipos inactivos que ya existan quedan como 'baja' (la carga
--    inicial no trae ninguno, pero así la regla vale siempre).
-- ---------------------------------------------------------------------
alter table public.inv_equipos
  add column tipo_baja text check (tipo_baja in ('baja', 'perdida'));

update public.inv_equipos set tipo_baja = 'baja' where not activo;

alter table public.inv_equipos drop constraint inv_equipos_baja;
alter table public.inv_equipos add constraint inv_equipos_baja check (
  (activo and fecha_baja is null and motivo_baja is null and tipo_baja is null)
  or (not activo and fecha_baja is not null and btrim(coalesce(motivo_baja, '')) <> ''
      and tipo_baja is not null)
);

comment on column public.inv_equipos.tipo_baja is
  'Por qué está inactivo: baja o perdida. Vacío si está activo.';

-- ---------------------------------------------------------------------
-- 2. Alta
--    El código sale del prefijo de la familia del artículo. El contador
--    sube en el mismo paso (y queda bloqueado hasta el final), así dos
--    altas a la vez nunca repiten número.
-- ---------------------------------------------------------------------
create function public.inv_equipo_alta(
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
  v_art     record;
  v_ubi     record;
  v_lugar   record;
  v_numero  integer;
  v_codigo  text;
  v_eq      public.inv_equipos;
begin
  if not public.inv_puede_operar() then
    raise exception 'No tenés permiso para dar de alta equipos.' using errcode = '42501';
  end if;

  if coalesce(p_estado, 'Disponible') not in ('Disponible', 'En uso', 'En reparación', 'Fuera de servicio') then
    raise exception 'Estado no válido: %.', p_estado;
  end if;
  if p_condicion is null or p_condicion not in ('Nuevo', 'Usado') then
    raise exception 'La condición tiene que ser Nuevo o Usado.';
  end if;
  if p_metros is not null and p_metros <= 0 then
    raise exception 'Los metros tienen que ser mayores que cero.';
  end if;

  -- Artículo: tiene que existir, estar activo y ser "por unidad".
  select a.empresa, a.control, a.activo, f.prefijo, f.activo as familia_activa
    into v_art
    from public.inv_catalogo a
    join public.inv_familias f on f.id = a.familia_id
   where a.id = p_articulo_id;
  if not found then
    raise exception 'El artículo no existe.';
  end if;
  if v_art.control <> 'unidad' then
    raise exception 'El artículo se controla por cantidad: va en stock, no como equipo.';
  end if;
  if not v_art.activo or not v_art.familia_activa then
    raise exception 'El artículo (o su familia) está inactivo.';
  end if;

  -- Ubicación: activa y de la misma empresa que el artículo.
  select u.empresa, u.activo into v_ubi
    from public.inv_ubicaciones u where u.id = p_ubicacion_id;
  if not found then
    raise exception 'La ubicación no existe.';
  end if;
  if not v_ubi.activo then
    raise exception 'La ubicación está inactiva.';
  end if;
  if v_ubi.empresa <> v_art.empresa then
    raise exception 'La ubicación y el artículo son de empresas distintas.';
  end if;

  -- Lugar (opcional): de esa ubicación y activo.
  if p_lugar_id is not null then
    select l.ubicacion_id, l.activo into v_lugar
      from public.inv_lugares l where l.id = p_lugar_id;
    if not found or v_lugar.ubicacion_id <> p_ubicacion_id then
      raise exception 'El lugar no pertenece a esa ubicación.';
    end if;
    if not v_lugar.activo then
      raise exception 'El lugar está inactivo.';
    end if;
  end if;

  -- Número nuevo para el prefijo (el contador solo sube).
  insert into public.inv_contadores as c (empresa, prefijo, ultimo_numero)
  values (v_art.empresa, v_art.prefijo, 1)
  on conflict (empresa, prefijo)
    do update set ultimo_numero = c.ultimo_numero + 1
  returning c.ultimo_numero into v_numero;

  v_codigo := format('CS-%s-%s', v_art.prefijo, lpad(v_numero::text, 4, '0'));

  insert into public.inv_equipos (
    empresa, codigo, articulo_id, fabricante, ubicacion_id, lugar_id,
    estado, condicion, numero_serie, metros, notas
  ) values (
    v_art.empresa, v_codigo, p_articulo_id,
    nullif(btrim(p_fabricante), ''), p_ubicacion_id, p_lugar_id,
    coalesce(p_estado, 'Disponible'), p_condicion,
    nullif(btrim(p_numero_serie), ''), p_metros, nullif(btrim(p_notas), '')
  )
  returning * into v_eq;

  insert into public.inv_movimientos (empresa, tipo, equipo_id, destino_id, estado_nuevo, observaciones)
  values (v_eq.empresa, 'ALTA', v_eq.id, v_eq.ubicacion_id, v_eq.estado, nullif(btrim(p_observaciones), ''));

  return v_eq;
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Editar
--    p_cambios es un objeto JSON solo con los campos que se cambian, por
--    ejemplo {"lugar_id": "...", "notas": null}. Un campo que no viene no
--    se toca; un campo que viene en null se vacía.
--    Campos editables: articulo_id, lugar_id, fabricante, numero_serie,
--    metros, condicion, notas. Cualquier otro se rechaza.
--    Se guarda en el movimiento solo lo que realmente cambió.
-- ---------------------------------------------------------------------
create function public.inv_equipo_editar(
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

  -- Artículo nuevo: por unidad, activo y de la misma empresa. El código no cambia.
  if v_nuevo.articulo_id is distinct from v_eq.articulo_id then
    select a.empresa, a.control, a.activo into v_art
      from public.inv_catalogo a where a.id = v_nuevo.articulo_id;
    if not found then
      raise exception 'El artículo no existe.';
    end if;
    if v_art.control <> 'unidad' then
      raise exception 'El artículo se controla por cantidad: no puede ser un equipo.';
    end if;
    if not v_art.activo then
      raise exception 'El artículo está inactivo.';
    end if;
    if v_art.empresa <> v_eq.empresa then
      raise exception 'El artículo es de otra empresa.';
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
-- 4. Cambiar estado
-- ---------------------------------------------------------------------
create function public.inv_equipo_cambiar_estado(
  p_equipo_id      uuid,
  p_estado         text,
  p_observaciones  text default null
)
returns public.inv_equipos
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_eq      public.inv_equipos;
  v_antes   text;
begin
  if not public.inv_puede_operar() then
    raise exception 'No tenés permiso para cambiar el estado de equipos.' using errcode = '42501';
  end if;

  if p_estado is null or p_estado not in ('Disponible', 'En uso', 'En reparación', 'Fuera de servicio') then
    raise exception 'Estado no válido: %. Opciones: Disponible, En uso, En reparación, Fuera de servicio.',
      coalesce(p_estado, 'vacío');
  end if;

  select * into v_eq from public.inv_equipos where id = p_equipo_id for update;
  if not found then
    raise exception 'El equipo no existe.';
  end if;
  if not v_eq.activo then
    raise exception 'El equipo % está inactivo: primero hay que revivirlo.', v_eq.codigo;
  end if;
  if v_eq.estado = p_estado then
    raise exception 'El equipo % ya está en estado %.', v_eq.codigo, p_estado;
  end if;

  v_antes := v_eq.estado;

  update public.inv_equipos e set estado = p_estado
   where e.id = v_eq.id
  returning * into v_eq;

  insert into public.inv_movimientos (empresa, tipo, equipo_id, estado_anterior, estado_nuevo, observaciones)
  values (v_eq.empresa, 'CAMBIO_ESTADO', v_eq.id, v_antes, v_eq.estado, nullif(btrim(p_observaciones), ''));

  return v_eq;
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Baja y pérdida
--    Las dos dejan el equipo inactivo con fecha y motivo; tipo_baja dice
--    cuál fue. Comparten una función interna que la app no puede llamar.
-- ---------------------------------------------------------------------
create function public.inv_equipo_desactivar(
  p_equipo_id      uuid,
  p_tipo_baja      text,
  p_motivo         text,
  p_observaciones  text
)
returns public.inv_equipos
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_eq  public.inv_equipos;
begin
  if not public.inv_puede_operar() then
    raise exception 'No tenés permiso para dar de baja ni registrar pérdidas.' using errcode = '42501';
  end if;
  if p_tipo_baja is null or p_tipo_baja not in ('baja', 'perdida') then
    raise exception 'Tipo de baja no válido.';
  end if;
  if btrim(coalesce(p_motivo, '')) = '' then
    raise exception 'El motivo es obligatorio.';
  end if;

  select * into v_eq from public.inv_equipos where id = p_equipo_id for update;
  if not found then
    raise exception 'El equipo no existe.';
  end if;
  if not v_eq.activo then
    raise exception 'El equipo % ya está inactivo (%).', v_eq.codigo, v_eq.tipo_baja;
  end if;

  update public.inv_equipos e
     set activo      = false,
         fecha_baja  = now(),
         motivo_baja = btrim(p_motivo),
         tipo_baja   = p_tipo_baja
   where e.id = v_eq.id
  returning * into v_eq;

  insert into public.inv_movimientos (empresa, tipo, equipo_id, origen_id, motivo, observaciones)
  values (v_eq.empresa,
          case p_tipo_baja when 'baja' then 'BAJA' else 'PERDIDA' end,
          v_eq.id, v_eq.ubicacion_id, btrim(p_motivo), nullif(btrim(p_observaciones), ''));

  return v_eq;
end;
$$;

create function public.inv_equipo_baja(
  p_equipo_id      uuid,
  p_motivo         text,
  p_observaciones  text default null
)
returns public.inv_equipos
language sql
security definer
set search_path = ''
as $$
  select * from public.inv_equipo_desactivar(p_equipo_id, 'baja', p_motivo, p_observaciones);
$$;

create function public.inv_equipo_perdida(
  p_equipo_id      uuid,
  p_motivo         text,
  p_observaciones  text default null
)
returns public.inv_equipos
language sql
security definer
set search_path = ''
as $$
  select * from public.inv_equipo_desactivar(p_equipo_id, 'perdida', p_motivo, p_observaciones);
$$;

-- ---------------------------------------------------------------------
-- 6. Revivir (solo admin)
--    Vuelve a activar el equipo con el mismo código y el mismo estado que
--    tenía. Los datos de la baja quedan en el movimiento (antes/después).
-- ---------------------------------------------------------------------
create function public.inv_equipo_revivir(
  p_equipo_id      uuid,
  p_observaciones  text default null
)
returns public.inv_equipos
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_eq       public.inv_equipos;
  v_cambios  jsonb;
begin
  if not public.inv_es_admin() then
    raise exception 'Solo un admin puede revivir equipos.' using errcode = '42501';
  end if;

  select * into v_eq from public.inv_equipos where id = p_equipo_id for update;
  if not found then
    raise exception 'El equipo no existe.';
  end if;
  if v_eq.activo then
    raise exception 'El equipo % ya está activo.', v_eq.codigo;
  end if;

  v_cambios := jsonb_build_object(
    'activo',      jsonb_build_object('antes', false,             'despues', true),
    'tipo_baja',   jsonb_build_object('antes', v_eq.tipo_baja,    'despues', null),
    'fecha_baja',  jsonb_build_object('antes', v_eq.fecha_baja,   'despues', null),
    'motivo_baja', jsonb_build_object('antes', v_eq.motivo_baja,  'despues', null)
  );

  update public.inv_equipos e
     set activo      = true,
         fecha_baja  = null,
         motivo_baja = null,
         tipo_baja   = null
   where e.id = v_eq.id
  returning * into v_eq;

  insert into public.inv_movimientos (empresa, tipo, equipo_id, destino_id, cambios, observaciones)
  values (v_eq.empresa, 'REVIVIR', v_eq.id, v_eq.ubicacion_id, v_cambios, nullif(btrim(p_observaciones), ''));

  return v_eq;
end;
$$;

-- ---------------------------------------------------------------------
-- 7. Comentarios y permisos
-- ---------------------------------------------------------------------
comment on function public.inv_equipo_alta(uuid, uuid, text, uuid, text, text, text, numeric, text, text) is
  'Alta de equipo con código nuevo. Operador o admin.';
comment on function public.inv_equipo_editar(uuid, jsonb, text) is
  'Edita datos del equipo (no código, ubicación, estado ni baja). Operador o admin.';
comment on function public.inv_equipo_cambiar_estado(uuid, text, text) is
  'Cambia el estado del equipo. Operador o admin.';
comment on function public.inv_equipo_desactivar(uuid, text, text, text) is
  'Interna: la usan inv_equipo_baja e inv_equipo_perdida. La app no la puede llamar.';
comment on function public.inv_equipo_baja(uuid, text, text) is
  'Baja lógica con motivo. Operador o admin.';
comment on function public.inv_equipo_perdida(uuid, text, text) is
  'Pérdida con motivo (queda inactivo). Operador o admin.';
comment on function public.inv_equipo_revivir(uuid, text) is
  'Vuelve a activar un equipo dado de baja o perdido. Solo admin.';

revoke execute on function
  public.inv_equipo_alta(uuid, uuid, text, uuid, text, text, text, numeric, text, text),
  public.inv_equipo_editar(uuid, jsonb, text),
  public.inv_equipo_cambiar_estado(uuid, text, text),
  public.inv_equipo_baja(uuid, text, text),
  public.inv_equipo_perdida(uuid, text, text),
  public.inv_equipo_revivir(uuid, text)
  from public, anon;

grant execute on function
  public.inv_equipo_alta(uuid, uuid, text, uuid, text, text, text, numeric, text, text),
  public.inv_equipo_editar(uuid, jsonb, text),
  public.inv_equipo_cambiar_estado(uuid, text, text),
  public.inv_equipo_baja(uuid, text, text),
  public.inv_equipo_perdida(uuid, text, text),
  public.inv_equipo_revivir(uuid, text)
  to authenticated;

-- La interna, nadie desde la API.
revoke execute on function public.inv_equipo_desactivar(uuid, text, text, text)
  from public, anon, authenticated;

commit;
