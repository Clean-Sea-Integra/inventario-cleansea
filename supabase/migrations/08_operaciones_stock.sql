-- =====================================================================
-- 08 · Operaciones de stock
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- Qué crea:
--   inv_stock_ingreso      suma cantidad a una línea (si no existe, la crea).
--   inv_stock_consumo      resta lo que se usó (motivo opcional).
--   inv_stock_perdida      resta lo que se perdió (motivo obligatorio).
--   inv_stock_ajuste       corrige la cantidad a lo que se contó (motivo obligatorio).
--   inv_stock_configurar   cambia el mínimo y las notas de una línea (solo admin).
--
-- Criterios:
--   - Cada operación, en una sola transacción: valida el permiso, bloquea la
--     línea mientras opera, cambia la cantidad y registra el movimiento.
--   - Operador y admin hacen ingreso, consumo, pérdida y ajuste; configurar
--     es solo admin y no deja movimiento.
--   - Todos los movimientos de stock guardan en "cambios" el lugar de la
--     línea y la cantidad antes y después:
--       {"lugar_id": ..., "cantidad": {"antes": X, "despues": Y}}
--     (lugar_id va en null si la línea no tiene lugar). Así no hace falta
--     tocar inv_movimientos (migración 05).
--   - La ubicación va en destino_id cuando entra stock (ingreso, ajuste que
--     suma) y en origen_id cuando sale (consumo, pérdida, ajuste que resta).
--   - Artículos con unidad 'u': cantidades enteras. En m, l y kg se aceptan
--     hasta 2 decimales (igual que la columna).
--   - Con artículo, familia, ubicación o lugar inactivo no se puede hacer
--     ingreso; consumo, pérdida y ajuste sí, para poder vaciar lo que quedó.
--   - Ninguna operación deja el stock bajo cero. Las líneas no se borran:
--     si quedan en 0, siguen existiendo.
--   - Sin traslados ni cambio de lugar (migración 09), ni importación (migración 11).
--   - Todas devuelven la línea de stock ya actualizada.
--
-- Seguridad: SECURITY DEFINER (la app no tiene permiso de escritura en las
-- tablas); cada función verifica el rol antes de hacer nada. Solo
-- authenticated puede ejecutarlas, nunca anon. Las dos funciones internas
-- no se pueden llamar desde la API.
-- Depende de 01 a 05 y de 07 (permisos con perfil activo).
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Validar una cantidad (interna)
--    Revisa que venga, que no tenga más de 2 decimales y que sea entera
--    si el artículo se cuenta por unidad. El signo lo revisa cada operación.
-- ---------------------------------------------------------------------
create function public.inv_stock_validar_cantidad(
  p_cantidad  numeric,
  p_unidad    text,
  p_nombre    text
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_cantidad is null then
    raise exception '% es obligatoria.', p_nombre;
  end if;
  if p_cantidad <> round(p_cantidad, 2) then
    raise exception '% admite hasta 2 decimales.', p_nombre;
  end if;
  if p_unidad = 'u' and p_cantidad <> trunc(p_cantidad) then
    raise exception '% tiene que ser un número entero: el artículo se cuenta por unidad.', p_nombre;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 2. Ingreso
--    La línea se identifica por artículo + ubicación + lugar. Si no existe,
--    se crea en 0 y se le suma la cantidad. Si dos ingresos crean la misma
--    línea a la vez, el segundo espera al primero y suma sobre ella.
-- ---------------------------------------------------------------------
create function public.inv_stock_ingreso(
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
  v_art    record;
  v_ubi    record;
  v_lugar  record;
  v_linea  public.inv_stock;
  v_antes  numeric;
begin
  if not public.inv_puede_operar() then
    raise exception 'No tenés permiso para registrar ingresos de stock.' using errcode = '42501';
  end if;

  -- Artículo: tiene que existir, estar activo (con su familia) y ser "por cantidad".
  select a.empresa, a.control, a.activo, a.unidad_medida, f.activo as familia_activa
    into v_art
    from public.inv_catalogo a
    join public.inv_familias f on f.id = a.familia_id
   where a.id = p_articulo_id;
  if not found then
    raise exception 'El artículo no existe.';
  end if;
  if v_art.control <> 'cantidad' then
    raise exception 'El artículo se controla por unidad: va como equipo, no en stock.';
  end if;
  if not v_art.activo or not v_art.familia_activa then
    raise exception 'El artículo (o su familia) está inactivo.';
  end if;

  perform public.inv_stock_validar_cantidad(p_cantidad, v_art.unidad_medida, 'La cantidad');
  if p_cantidad <= 0 then
    raise exception 'La cantidad tiene que ser mayor que cero.';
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

  -- Crear la línea si no existe (si ya existe, no hace nada) y bloquearla.
  insert into public.inv_stock (empresa, articulo_id, ubicacion_id, lugar_id, cantidad)
  values (v_art.empresa, p_articulo_id, p_ubicacion_id, p_lugar_id, 0)
  on conflict do nothing;

  select * into v_linea
    from public.inv_stock s
   where s.articulo_id  = p_articulo_id
     and s.ubicacion_id = p_ubicacion_id
     and s.lugar_id is not distinct from p_lugar_id
     for update;

  v_antes := v_linea.cantidad;

  update public.inv_stock s set cantidad = s.cantidad + p_cantidad
   where s.id = v_linea.id
  returning * into v_linea;

  insert into public.inv_movimientos (empresa, tipo, articulo_id, cantidad, destino_id, cambios, observaciones)
  values (v_linea.empresa, 'INGRESO', v_linea.articulo_id, p_cantidad, v_linea.ubicacion_id,
          jsonb_build_object('lugar_id', v_linea.lugar_id,
                             'cantidad', jsonb_build_object('antes', v_antes, 'despues', v_linea.cantidad)),
          nullif(btrim(p_observaciones), ''));

  return v_linea;
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Consumo y pérdida
--    Las dos restan de una línea existente sin bajar de cero; en la
--    pérdida el motivo es obligatorio. Comparten una función interna que la
--    app no puede llamar.
-- ---------------------------------------------------------------------
create function public.inv_stock_salida(
  p_stock_id       uuid,
  p_tipo           text,
  p_cantidad       numeric,
  p_motivo         text,
  p_observaciones  text
)
returns public.inv_stock
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_linea   public.inv_stock;
  v_unidad  text;
  v_antes   numeric;
begin
  if not public.inv_puede_operar() then
    raise exception 'No tenés permiso para registrar consumos ni pérdidas de stock.' using errcode = '42501';
  end if;
  if p_tipo is null or p_tipo not in ('CONSUMO', 'PERDIDA') then
    raise exception 'Tipo de salida no válido.';
  end if;
  if p_tipo = 'PERDIDA' and btrim(coalesce(p_motivo, '')) = '' then
    raise exception 'El motivo es obligatorio.';
  end if;

  select * into v_linea from public.inv_stock where id = p_stock_id for update;
  if not found then
    raise exception 'La línea de stock no existe.';
  end if;

  select a.unidad_medida into v_unidad
    from public.inv_catalogo a where a.id = v_linea.articulo_id;

  perform public.inv_stock_validar_cantidad(p_cantidad, v_unidad, 'La cantidad');
  if p_cantidad <= 0 then
    raise exception 'La cantidad tiene que ser mayor que cero.';
  end if;
  if p_cantidad > v_linea.cantidad then
    raise exception 'No alcanza: hay % % y se quieren sacar % %.',
      trim_scale(v_linea.cantidad), v_unidad, trim_scale(p_cantidad), v_unidad;
  end if;

  v_antes := v_linea.cantidad;

  update public.inv_stock s set cantidad = s.cantidad - p_cantidad
   where s.id = v_linea.id
  returning * into v_linea;

  insert into public.inv_movimientos (empresa, tipo, articulo_id, cantidad, origen_id, cambios, motivo, observaciones)
  values (v_linea.empresa, p_tipo, v_linea.articulo_id, p_cantidad, v_linea.ubicacion_id,
          jsonb_build_object('lugar_id', v_linea.lugar_id,
                             'cantidad', jsonb_build_object('antes', v_antes, 'despues', v_linea.cantidad)),
          nullif(btrim(p_motivo), ''), nullif(btrim(p_observaciones), ''));

  return v_linea;
end;
$$;

create function public.inv_stock_consumo(
  p_stock_id       uuid,
  p_cantidad       numeric,
  p_motivo         text default null,
  p_observaciones  text default null
)
returns public.inv_stock
language sql
security definer
set search_path = ''
as $$
  select * from public.inv_stock_salida(p_stock_id, 'CONSUMO', p_cantidad, p_motivo, p_observaciones);
$$;

create function public.inv_stock_perdida(
  p_stock_id       uuid,
  p_cantidad       numeric,
  p_motivo         text,
  p_observaciones  text default null
)
returns public.inv_stock
language sql
security definer
set search_path = ''
as $$
  select * from public.inv_stock_salida(p_stock_id, 'PERDIDA', p_cantidad, p_motivo, p_observaciones);
$$;

-- ---------------------------------------------------------------------
-- 4. Ajuste
--    Recibe la cantidad contada; el movimiento guarda la diferencia con
--    signo (+ suma, - resta). Si lo contado es igual a lo que hay, no hay
--    nada que ajustar.
-- ---------------------------------------------------------------------
create function public.inv_stock_ajuste(
  p_stock_id          uuid,
  p_cantidad_contada  numeric,
  p_motivo            text,
  p_observaciones     text default null
)
returns public.inv_stock
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_linea       public.inv_stock;
  v_unidad      text;
  v_antes       numeric;
  v_diferencia  numeric;
begin
  if not public.inv_puede_operar() then
    raise exception 'No tenés permiso para ajustar stock.' using errcode = '42501';
  end if;
  if btrim(coalesce(p_motivo, '')) = '' then
    raise exception 'El motivo es obligatorio.';
  end if;

  select * into v_linea from public.inv_stock where id = p_stock_id for update;
  if not found then
    raise exception 'La línea de stock no existe.';
  end if;

  select a.unidad_medida into v_unidad
    from public.inv_catalogo a where a.id = v_linea.articulo_id;

  perform public.inv_stock_validar_cantidad(p_cantidad_contada, v_unidad, 'La cantidad contada');
  if p_cantidad_contada < 0 then
    raise exception 'La cantidad contada no puede ser negativa.';
  end if;

  v_antes      := v_linea.cantidad;
  v_diferencia := p_cantidad_contada - v_antes;
  if v_diferencia = 0 then
    raise exception 'La cantidad contada es igual a la que hay (% %): no hay nada que ajustar.',
      trim_scale(v_antes), v_unidad;
  end if;

  update public.inv_stock s set cantidad = p_cantidad_contada
   where s.id = v_linea.id
  returning * into v_linea;

  insert into public.inv_movimientos (empresa, tipo, articulo_id, cantidad, origen_id, destino_id,
                                      cambios, motivo, observaciones)
  values (v_linea.empresa, 'AJUSTE', v_linea.articulo_id, v_diferencia,
          case when v_diferencia < 0 then v_linea.ubicacion_id end,
          case when v_diferencia > 0 then v_linea.ubicacion_id end,
          jsonb_build_object('lugar_id', v_linea.lugar_id,
                             'cantidad', jsonb_build_object('antes', v_antes, 'despues', v_linea.cantidad)),
          btrim(p_motivo), nullif(btrim(p_observaciones), ''));

  return v_linea;
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Configurar (solo admin)
--    p_cambios es un objeto JSON solo con lo que se cambia, por ejemplo
--    {"minimo": 20} o {"notas": null}. Lo que no viene no se toca; lo que
--    viene en null se vacía. Campos: minimo, notas. No deja movimiento.
-- ---------------------------------------------------------------------
create function public.inv_stock_configurar(
  p_stock_id  uuid,
  p_cambios   jsonb
)
returns public.inv_stock
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_editables constant text[] := array['minimo', 'notas'];
  v_linea   public.inv_stock;
  v_ajenos  text[];
  v_unidad  text;
  v_minimo  numeric;
  v_notas   text;
begin
  if not public.inv_es_admin() then
    raise exception 'Solo un admin puede cambiar el mínimo y las notas del stock.' using errcode = '42501';
  end if;

  if p_cambios is null or jsonb_typeof(p_cambios) <> 'object' then
    raise exception 'Los cambios tienen que venir como un objeto JSON.';
  end if;

  select array_agg(k order by k) into v_ajenos
    from jsonb_object_keys(p_cambios) k
   where k <> all (c_editables);
  if v_ajenos is not null then
    raise exception 'Estos campos no se pueden cambiar acá: %', array_to_string(v_ajenos, ', ');
  end if;

  select * into v_linea from public.inv_stock where id = p_stock_id for update;
  if not found then
    raise exception 'La línea de stock no existe.';
  end if;

  -- Cómo quedaría: lo que no viene queda igual.
  v_minimo := v_linea.minimo;
  v_notas  := v_linea.notas;

  if p_cambios ? 'minimo' then
    if jsonb_typeof(p_cambios -> 'minimo') not in ('number', 'null') then
      raise exception 'El mínimo tiene que ser un número.';
    end if;
    v_minimo := (p_cambios ->> 'minimo')::numeric;
    if v_minimo is not null then
      select a.unidad_medida into v_unidad
        from public.inv_catalogo a where a.id = v_linea.articulo_id;
      perform public.inv_stock_validar_cantidad(v_minimo, v_unidad, 'El mínimo');
      if v_minimo < 0 then
        raise exception 'El mínimo no puede ser negativo.';
      end if;
    end if;
  end if;

  if p_cambios ? 'notas' then
    if jsonb_typeof(p_cambios -> 'notas') not in ('string', 'null') then
      raise exception 'Las notas tienen que ser texto.';
    end if;
    v_notas := nullif(btrim(p_cambios ->> 'notas'), '');
  end if;

  if v_minimo is not distinct from v_linea.minimo and v_notas is not distinct from v_linea.notas then
    raise exception 'No hay cambios para guardar.';
  end if;

  update public.inv_stock s
     set minimo = v_minimo,
         notas  = v_notas
   where s.id = v_linea.id
  returning * into v_linea;

  return v_linea;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Comentarios y permisos
-- ---------------------------------------------------------------------
comment on function public.inv_stock_validar_cantidad(numeric, text, text) is
  'Interna: valida decimales y enteros según la unidad. La app no la puede llamar.';
comment on function public.inv_stock_ingreso(uuid, uuid, numeric, uuid, text) is
  'Ingreso de stock; crea la línea si no existe. Operador o admin.';
comment on function public.inv_stock_salida(uuid, text, numeric, text, text) is
  'Interna: la usan inv_stock_consumo e inv_stock_perdida. La app no la puede llamar.';
comment on function public.inv_stock_consumo(uuid, numeric, text, text) is
  'Consumo de stock (motivo opcional). Operador o admin.';
comment on function public.inv_stock_perdida(uuid, numeric, text, text) is
  'Pérdida de stock con motivo. Operador o admin.';
comment on function public.inv_stock_ajuste(uuid, numeric, text, text) is
  'Ajuste a la cantidad contada, con motivo. Operador o admin.';
comment on function public.inv_stock_configurar(uuid, jsonb) is
  'Cambia mínimo y notas de una línea, sin movimiento. Solo admin.';

revoke execute on function
  public.inv_stock_ingreso(uuid, uuid, numeric, uuid, text),
  public.inv_stock_consumo(uuid, numeric, text, text),
  public.inv_stock_perdida(uuid, numeric, text, text),
  public.inv_stock_ajuste(uuid, numeric, text, text),
  public.inv_stock_configurar(uuid, jsonb)
  from public, anon;

grant execute on function
  public.inv_stock_ingreso(uuid, uuid, numeric, uuid, text),
  public.inv_stock_consumo(uuid, numeric, text, text),
  public.inv_stock_perdida(uuid, numeric, text, text),
  public.inv_stock_ajuste(uuid, numeric, text, text),
  public.inv_stock_configurar(uuid, jsonb)
  to authenticated;

-- Las internas, nadie desde la API.
revoke execute on function
  public.inv_stock_validar_cantidad(numeric, text, text),
  public.inv_stock_salida(uuid, text, numeric, text, text)
  from public, anon, authenticated;

commit;
