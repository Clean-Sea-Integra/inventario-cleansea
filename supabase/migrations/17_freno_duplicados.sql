-- =====================================================================
-- 17 · Freno a los guardados repetidos
-- Módulo de Inventario Clean Sea (plataforma Integra)
--
-- El problema: la app guarda, la base lo registra, pero se corta internet antes de la
-- respuesta. Si la persona vuelve a guardar, queda cargado dos veces.
--
-- La solución: cada formulario abierto tiene una clave única (uuid) y la manda con el guardado,
-- en el encabezado "x-inv-operacion". La clave queda en los movimientos. Si llega otro guardado
-- con una clave que ya está, se rechaza entero: no queda nada a medias.
--
-- Qué crea:
--   inv_movimientos.operacion       la clave del guardado. Vacía en todo lo anterior y en lo que
--                                   llega sin clave (importaciones, SQL Editor).
--   inv_movimientos_por_operacion   índice para encontrarla.
--   inv_movimientos_operacion()     control (trigger) al registrar cada movimiento (interna).
--
-- Por qué en los movimientos: todas las operaciones de equipos, stock y remitos dejan al menos
-- uno, así que el control las cubre a todas sin reescribirlas. Un guardado puede dejar varios
-- (un remito deja uno por ítem): comparten la clave y pasan juntos.
--
-- Qué no cubre: cargar lo mismo a mano en otro formulario (es otra clave), y lo que no deja
-- movimientos (Admin y mínimos de stock), que al repetirse queda igual.
--
-- No modifica movimientos existentes: agregar una columna vacía no los toca.
-- Depende de 01 a 16.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. La clave del guardado
--    El índice no es único a propósito: un guardado puede dejar varios movimientos.
-- ---------------------------------------------------------------------
alter table public.inv_movimientos
  add column operacion uuid;

create index inv_movimientos_por_operacion on public.inv_movimientos (operacion)
  where operacion is not null;

comment on column public.inv_movimientos.operacion is
  'Clave del guardado que lo creó, que manda la app. La comparten los movimientos de un mismo guardado; no se acepta en otro.';

-- ---------------------------------------------------------------------
-- 2. El control
--    inv.operacion recuerda, solo hasta el final de la transacción, la clave que ya se aceptó:
--    el primer movimiento del guardado la controla y los demás pasan.
--    La traba hace esperar a otro guardado simultáneo con la misma clave hasta que termine el
--    primero. Recién después se mira si la clave ya está, y ahí ya se ve lo que guardó.
--    La app reconoce el rechazo por el hint.
-- ---------------------------------------------------------------------
create function public.inv_movimientos_operacion()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_texto  text := btrim(nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-inv-operacion');
  v_clave  uuid;
begin
  if coalesce(v_texto, '') = '' then
    return new;
  end if;
  if v_texto !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    raise exception 'La clave del guardado no es válida.';
  end if;
  v_clave := v_texto::uuid;

  if current_setting('inv.operacion', true) is distinct from v_clave::text then
    perform pg_advisory_xact_lock(hashtextextended('inv.operacion:' || v_clave::text, 0));
    if exists (select 1 from public.inv_movimientos m where m.operacion = v_clave) then
      raise exception 'Esto ya se había guardado: no se cargó de nuevo.'
        using hint = 'operacion_repetida';
    end if;
    perform set_config('inv.operacion', v_clave::text, true);
  end if;

  new.operacion := v_clave;
  return new;
end;
$$;

revoke execute on function public.inv_movimientos_operacion() from public, anon, authenticated;

create trigger inv_movimientos_operacion
  before insert on public.inv_movimientos
  for each row execute function public.inv_movimientos_operacion();

commit;
