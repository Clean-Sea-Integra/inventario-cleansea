import { supabase } from "../lib/supabase";
import { normalizar } from "../lib/formatos";
import { guardar } from "./guardar";

// Supabase entrega como máximo 1000 filas por consulta: se pide en tandas
// hasta completar el total, para que no falten filas sin avisar.
const TANDA = 1000;

export async function leerTodo(tabla, columnas, filtrar = (consulta) => consulta, orden = "id") {
  const filas = [];
  for (;;) {
    const { data, error, count } = await filtrar(supabase.from(tabla).select(columnas, { count: "exact" }))
      .order(orden)
      .range(filas.length, filas.length + TANDA - 1);
    if (error) throw error;
    filas.push(...data);
    if (data.length === 0 || filas.length >= count) return filas;
  }
}

const porId = (filas) => new Map(filas.map((f) => [f.id, f]));
const porNombre = (a, b) => a.nombre.localeCompare(b.nombre, "es");

// Equipos (también los inactivos) con los nombres ya resueltos, más las listas para filtrar.
export async function leerEquipos() {
  const [equipos, catalogo, familias, subtipos, ubicaciones, lugares, alias, vencidos] = await Promise.all([
    leerTodo("inv_equipos", "id, codigo, codigo_anterior, articulo_id, ubicacion_id, lugar_id, estado, condicion, numero_serie, metros, fecha_ult_mant, fecha_prox_mant, notas, activo, tipo_baja, fecha_baja, motivo_baja, remito_en_transito_id"),
    leerTodo("inv_catalogo", "id, nombre, familia_id, subtipo_id, lleva_mantenimiento"),
    leerTodo("inv_familias", "id, nombre"),
    leerTodo("inv_subtipos", "id, nombre, familia_id"),
    leerTodo("inv_ubicaciones", "id, codigo, nombre, activo"),
    leerTodo("inv_lugares", "id, nombre"),
    leerTodo("inv_alias", "id, articulo_id, alias"),
    // Qué está vencido lo decide la vista de la base.
    leerTodo("inv_equipos_mantenimiento", "equipo_id",
      (consulta) => consulta.eq("estado_mant", "vencido"), "equipo_id"),
  ]);

  const articulos = porId(catalogo);
  const familia = porId(familias);
  const subtipo = porId(subtipos);
  const ubicacion = porId(ubicaciones);
  const lugar = porId(lugares);

  const aliasDe = new Map();
  for (const a of alias) {
    aliasDe.set(a.articulo_id, `${aliasDe.get(a.articulo_id) ?? ""} ${a.alias}`);
  }

  const estaVencido = new Set(vencidos.map((v) => v.equipo_id));
  const lista = equipos
    .map((e) => {
      const art = articulos.get(e.articulo_id);
      return {
        ...e,
        articulo: art?.nombre ?? "",
        familiaId: art?.familia_id ?? "",
        familia: familia.get(art?.familia_id)?.nombre ?? "",
        subtipoId: art?.subtipo_id ?? "",
        subtipo: subtipo.get(art?.subtipo_id)?.nombre ?? "",
        ubicacion: ubicacion.get(e.ubicacion_id)?.nombre ?? "",
        ubicacionCodigo: ubicacion.get(e.ubicacion_id)?.codigo ?? "",
        lugar: lugar.get(e.lugar_id)?.nombre ?? "",
        llevaMantenimiento: art?.lleva_mantenimiento ?? false,
        vencido: estaVencido.has(e.id),
        busqueda: normalizar(
          [e.codigo, e.codigo_anterior, art?.nombre, aliasDe.get(e.articulo_id), e.numero_serie, e.notas].join(" "),
        ),
      };
    })
    .sort((a, b) => a.codigo.localeCompare(b.codigo));

  return {
    equipos: lista,
    familias: [...familias].sort(porNombre),
    subtipos: [...subtipos].sort(porNombre),
    ubicaciones: [...ubicaciones].sort(porNombre),
  };
}

// Equipos con mantenimiento vencido, próximo o sin fecha, según la vista de la
// base, con los nombres resueltos. Primero lo más atrasado.
export async function leerPendientesMantenimiento() {
  const [pendientes, catalogo, familias, ubicaciones, lugares, alias] = await Promise.all([
    leerTodo("inv_equipos_mantenimiento",
      "equipo_id, codigo, articulo_id, ubicacion_id, lugar_id, estado, remito_en_transito_id, lleva_mantenimiento, frecuencia_mant_dias, fecha_ult_mant, fecha_prox_mant, dias_para_vencer, estado_mant",
      (consulta) => consulta.in("estado_mant", ["vencido", "proximo", "sin_fecha"]), "equipo_id"),
    leerTodo("inv_catalogo", "id, nombre, familia_id"),
    leerTodo("inv_familias", "id, nombre"),
    leerTodo("inv_ubicaciones", "id, nombre"),
    leerTodo("inv_lugares", "id, nombre"),
    leerTodo("inv_alias", "id, articulo_id, alias"),
  ]);

  const articulos = porId(catalogo);
  const ubicacion = porId(ubicaciones);
  const lugar = porId(lugares);

  const aliasDe = new Map();
  for (const a of alias) {
    aliasDe.set(a.articulo_id, `${aliasDe.get(a.articulo_id) ?? ""} ${a.alias}`);
  }

  const equipos = pendientes
    .map((e) => {
      const art = articulos.get(e.articulo_id);
      return {
        ...e,
        id: e.equipo_id,
        articulo: art?.nombre ?? "",
        familiaId: art?.familia_id ?? "",
        ubicacion: ubicacion.get(e.ubicacion_id)?.nombre ?? "",
        lugar: lugar.get(e.lugar_id)?.nombre ?? "",
        llevaMantenimiento: e.lleva_mantenimiento,
        frecuenciaDias: e.frecuencia_mant_dias,
        dias: e.dias_para_vencer,
        busqueda: normalizar([e.codigo, art?.nombre, aliasDe.get(e.articulo_id)].join(" ")),
      };
    })
    .sort((a, b) => (a.dias ?? 0) - (b.dias ?? 0) || a.codigo.localeCompare(b.codigo));

  return {
    equipos,
    familias: [...familias].sort(porNombre),
    ubicaciones: [...ubicaciones].sort(porNombre),
  };
}

// Una fila por una columna, o null si no existe.
async function leerUna(tabla, columnas, campo, valor) {
  if (!valor) return null;
  const { data, error } = await supabase.from(tabla).select(columnas).eq(campo, valor).maybeSingle();
  if (error) throw error;
  return data;
}

// Todos los datos de un equipo por su código, o null si no existe.
export async function leerEquipo(codigo) {
  const equipo = await leerUna(
    "inv_equipos",
    "id, codigo, codigo_anterior, articulo_id, fabricante, ubicacion_id, lugar_id, estado, condicion, numero_serie, metros, notas, fecha_ult_mant, fecha_prox_mant, activo, fecha_baja, motivo_baja, tipo_baja, remito_en_transito_id",
    "codigo",
    codigo,
  );
  if (!equipo) return null;

  const [articulo, ubicacion, lugar] = await Promise.all([
    leerUna("inv_catalogo", "nombre, familia_id, subtipo_id, fabricante, modelo, capacidad, lleva_mantenimiento, frecuencia_mant_dias", "id", equipo.articulo_id),
    leerUna("inv_ubicaciones", "nombre", "id", equipo.ubicacion_id),
    leerUna("inv_lugares", "nombre", "id", equipo.lugar_id),
  ]);
  const [familia, subtipo, remito, mantenimiento] = await Promise.all([
    leerUna("inv_familias", "nombre", "id", articulo?.familia_id),
    leerUna("inv_subtipos", "nombre", "id", articulo?.subtipo_id),
    leerUna("inv_remitos", "numero, destino_id", "id", equipo.remito_en_transito_id),
    leerUna("inv_equipos_mantenimiento", "estado_mant", "equipo_id", equipo.id),
  ]);
  const destino = await leerUna("inv_ubicaciones", "nombre", "id", remito?.destino_id);

  return {
    ...equipo,
    articulo: articulo?.nombre,
    familia: familia?.nombre,
    subtipo: subtipo?.nombre,
    // El fabricante del equipo manda; si no tiene, el del catálogo.
    fabricante: equipo.fabricante ?? articulo?.fabricante,
    // Para editar: el propio del equipo y el del catálogo, por separado.
    fabricantePropio: equipo.fabricante,
    fabricanteCatalogo: articulo?.fabricante,
    modelo: articulo?.modelo,
    capacidad: articulo?.capacidad,
    llevaMantenimiento: articulo?.lleva_mantenimiento ?? false,
    frecuenciaDias: articulo?.frecuencia_mant_dias,
    ubicacion: ubicacion?.nombre,
    lugar: lugar?.nombre,
    transito: remito && { numero: remito.numero, destino: destino?.nombre },
    // Qué está vencido lo decide la vista de la base (solo tiene equipos activos).
    vencido: mantenimiento?.estado_mant === "vencido",
  };
}

// Líneas de stock con los nombres ya resueltos, lo que está en tránsito y las
// listas para filtrar.
export async function leerStock() {
  const [stock, catalogo, familias, subtipos, ubicaciones, lugares, alias, enCamino] = await Promise.all([
    leerTodo("inv_stock", "id, articulo_id, ubicacion_id, lugar_id, cantidad, minimo, notas, codigos_anteriores"),
    leerTodo("inv_catalogo", "id, nombre, familia_id, subtipo_id, unidad_medida"),
    leerTodo("inv_familias", "id, nombre"),
    leerTodo("inv_subtipos", "id, nombre, familia_id"),
    leerTodo("inv_ubicaciones", "id, nombre"),
    leerTodo("inv_lugares", "id, nombre"),
    leerTodo("inv_alias", "id, articulo_id, alias"),
    // Stock enviado en remitos pendientes: ya no está en el origen ni todavía
    // en el destino.
    leerTodo("inv_remito_items", "id, articulo_id, cantidad, inv_remitos!inner(estado, destino_id)",
      (consulta) => consulta.not("articulo_id", "is", null).eq("inv_remitos.estado", "Emitido")),
  ]);

  const articulos = porId(catalogo);
  const familia = porId(familias);
  const ubicacion = porId(ubicaciones);
  const lugar = porId(lugares);

  const aliasDe = new Map();
  for (const a of alias) {
    aliasDe.set(a.articulo_id, `${aliasDe.get(a.articulo_id) ?? ""} ${a.alias}`);
  }

  const lineas = stock
    .map((s) => {
      const art = articulos.get(s.articulo_id);
      const nombreLugar = lugar.get(s.lugar_id)?.nombre ?? "";
      return {
        ...s,
        cantidad: Number(s.cantidad),
        minimo: s.minimo === null ? null : Number(s.minimo),
        articulo: art?.nombre ?? "",
        unidad: art?.unidad_medida ?? "",
        familiaId: art?.familia_id ?? "",
        familia: familia.get(art?.familia_id)?.nombre ?? "",
        subtipoId: art?.subtipo_id ?? "",
        ubicacion: ubicacion.get(s.ubicacion_id)?.nombre ?? "",
        lugar: nombreLugar,
        busqueda: normalizar(
          [art?.nombre, aliasDe.get(s.articulo_id), nombreLugar, s.notas, s.codigos_anteriores?.join(" ")].join(" "),
        ),
      };
    })
    .sort((a, b) =>
      a.articulo.localeCompare(b.articulo, "es")
      || a.ubicacion.localeCompare(b.ubicacion, "es")
      || a.lugar.localeCompare(b.lugar, "es"));

  const transito = enCamino.map((i) => {
    const art = articulos.get(i.articulo_id);
    return {
      articulo_id: i.articulo_id,
      destino_id: i.inv_remitos.destino_id,
      cantidad: Number(i.cantidad),
      articulo: art?.nombre ?? "",
      unidad: art?.unidad_medida ?? "",
      familiaId: art?.familia_id ?? "",
      familia: familia.get(art?.familia_id)?.nombre ?? "",
      subtipoId: art?.subtipo_id ?? "",
      busqueda: normalizar([art?.nombre, aliasDe.get(i.articulo_id)].join(" ")),
    };
  });

  return {
    lineas,
    transito,
    familias: [...familias].sort(porNombre),
    subtipos: [...subtipos].sort(porNombre),
    ubicaciones: [...ubicaciones].sort(porNombre),
  };
}

// Nombres de las filas pedidas, como mapa id → nombre.
async function nombresDe(tabla, ids) {
  if (ids.length === 0) return new Map();
  const { data, error } = await supabase.from(tabla).select("id, nombre").in("id", ids);
  if (error) throw error;
  return new Map(data.map((f) => [f.id, f.nombre]));
}

// Números de los remitos pedidos, como mapa id → número.
async function numerosDeRemito(ids) {
  if (ids.length === 0) return new Map();
  const { data, error } = await supabase.from("inv_remitos").select("id, numero").in("id", ids);
  if (error) throw error;
  return new Map(data.map((r) => [r.id, r.numero]));
}

// Mantenimientos de un equipo, del más nuevo al más viejo (por la fecha en que
// se hicieron), con quién los cargó.
export async function leerMantenimientos(equipoId) {
  const [mantenimientos, perfiles] = await Promise.all([
    supabase
      .from("inv_mantenimientos")
      .select("id, fecha, tipo, descripcion, responsable, resultado, observaciones, created_at, creado_por")
      .eq("equipo_id", equipoId)
      .order("fecha", { ascending: false })
      .order("created_at", { ascending: false }),
    supabase.rpc("inv_nombres_perfiles"),
  ]);
  if (mantenimientos.error) throw mantenimientos.error;
  if (perfiles.error) throw perfiles.error;

  const persona = porId(perfiles.data);
  return mantenimientos.data.map((m) => ({
    ...m,
    quien: m.creado_por ? persona.get(m.creado_por)?.nombre ?? "Usuario sin perfil" : "Sin usuario",
  }));
}

// Movimientos de un equipo, del más nuevo al más viejo, con quién los hizo
// y los ids de artículo y lugar cambiados por sus nombres.
export async function leerHistorial(equipoId) {
  const [movimientos, perfiles] = await Promise.all([
    supabase
      .from("inv_movimientos")
      .select("id, tipo, estado_anterior, estado_nuevo, origen_id, destino_id, remito_id, cambios, motivo, observaciones, created_at, creado_por, inv_mantenimientos(fecha, tipo, resultado)")
      .eq("equipo_id", equipoId)
      .order("created_at", { ascending: false }),
    supabase.rpc("inv_nombres_perfiles"),
  ]);
  if (movimientos.error) throw movimientos.error;
  if (perfiles.error) throw perfiles.error;

  const idsDe = (campo) => [...new Set(
    movimientos.data.flatMap((m) => [m.cambios?.[campo]?.antes, m.cambios?.[campo]?.despues]).filter(Boolean),
  )];
  const delRemito = movimientos.data.filter((m) => m.remito_id);
  const unicos = (valores) => [...new Set(valores.filter(Boolean))];
  const [articulos, lugares, ubicaciones, remitos] = await Promise.all([
    nombresDe("inv_catalogo", idsDe("articulo_id")),
    nombresDe("inv_lugares", idsDe("lugar_id")),
    nombresDe("inv_ubicaciones", unicos(delRemito.flatMap((m) => [m.origen_id, m.destino_id]))),
    numerosDeRemito(unicos(delRemito.map((m) => m.remito_id))),
  ]);

  const persona = porId(perfiles.data);
  const nombres = { articulo_id: articulos, lugar_id: lugares };

  return movimientos.data.map((m) => ({
    ...m,
    quien: m.creado_por ? persona.get(m.creado_por)?.nombre ?? "Usuario sin perfil" : "Sin usuario",
    traslado: m.remito_id && {
      numero: remitos.get(m.remito_id),
      origen: ubicaciones.get(m.origen_id),
      destino: ubicaciones.get(m.destino_id),
    },
    cambios: m.cambios && Object.fromEntries(
      Object.entries(m.cambios).map(([campo, { antes, despues }]) => {
        const nombre = (v) => nombres[campo]?.get(v) ?? v;
        return [campo, { antes: nombre(antes), despues: nombre(despues) }];
      }),
    ),
  }));
}

// Operaciones: la base valida el permiso, cambia y registra. `clave` es la del formulario abierto.
export const registrarMantenimiento = (id, v, clave) =>
  guardar("inv_equipo_registrar_mantenimiento", {
    p_equipo_id: id,
    p_fecha: v.fecha,
    p_tipo: v.tipo,
    p_descripcion: v.descripcion,
    p_responsable: v.responsable,
    p_resultado: v.resultado,
    p_observaciones: v.observaciones,
  }, clave);
export const fijarProximoMantenimiento = (id, fecha, observaciones, clave) =>
  guardar("inv_equipo_fijar_prox_mant", { p_equipo_id: id, p_fecha: fecha, p_observaciones: observaciones }, clave);
export const cambiarEstado = (id, estado, observaciones, clave) =>
  guardar("inv_equipo_cambiar_estado", { p_equipo_id: id, p_estado: estado, p_observaciones: observaciones }, clave);

export const darDeBaja = (id, motivo, observaciones, clave) =>
  guardar("inv_equipo_baja", { p_equipo_id: id, p_motivo: motivo, p_observaciones: observaciones }, clave);

export const registrarPerdida = (id, motivo, observaciones, clave) =>
  guardar("inv_equipo_perdida", { p_equipo_id: id, p_motivo: motivo, p_observaciones: observaciones }, clave);

export const revivir = (id, observaciones, clave) =>
  guardar("inv_equipo_revivir", { p_equipo_id: id, p_observaciones: observaciones }, clave);

// Lo que ofrecen los formularios de alta e ingreso: artículos (por unidad o
// por cantidad), ubicaciones y lugares.
export async function leerOpciones(control = "unidad") {
  const [catalogo, familias, ubicaciones, lugares, alias] = await Promise.all([
    leerTodo("inv_catalogo", "id, nombre, familia_id, control, activo, fabricante, unidad_medida"),
    leerTodo("inv_familias", "id, nombre, activo"),
    leerTodo("inv_ubicaciones", "id, nombre, activo"),
    leerTodo("inv_lugares", "id, nombre, ubicacion_id, activo"),
    leerTodo("inv_alias", "id, articulo_id, alias"),
  ]);

  const familia = porId(familias);
  const aliasDe = new Map();
  for (const a of alias) {
    aliasDe.set(a.articulo_id, [...(aliasDe.get(a.articulo_id) ?? []), a.alias]);
  }

  return {
    articulos: catalogo
      .filter((a) => a.control === control)
      .map((a) => ({
        ...a,
        activo: a.activo && (familia.get(a.familia_id)?.activo ?? false),
        alias: aliasDe.get(a.id) ?? [],
        busqueda: normalizar([a.nombre, ...(aliasDe.get(a.id) ?? [])].join(" ")),
      }))
      .sort(porNombre),
    familias: [...familias].sort(porNombre),
    ubicaciones: [...ubicaciones].sort(porNombre),
    lugares: [...lugares].sort(porNombre),
  };
}

// Devuelve el equipo creado (con su código).
export function altaEquipo(d, clave) {
  return guardar("inv_equipo_alta", {
    p_articulo_id: d.articulo_id,
    p_ubicacion_id: d.ubicacion_id,
    p_condicion: d.condicion,
    p_lugar_id: d.lugar_id,
    p_estado: d.estado,
    p_fabricante: d.fabricante,
    p_numero_serie: d.numero_serie,
    p_metros: d.metros,
    p_notas: d.notas,
    p_observaciones: d.observaciones,
  }, clave);
}

// `cambios` lleva solo los campos modificados.
export const editarEquipo = (id, cambios, observaciones, clave) =>
  guardar("inv_equipo_editar", { p_equipo_id: id, p_cambios: cambios, p_observaciones: observaciones }, clave);

// Operaciones de stock sobre una línea existente.
export const consumirStock = (id, cantidad, motivo, observaciones, clave) =>
  guardar("inv_stock_consumo", { p_stock_id: id, p_cantidad: cantidad, p_motivo: motivo, p_observaciones: observaciones }, clave);

export const perderStock = (id, cantidad, motivo, observaciones, clave) =>
  guardar("inv_stock_perdida", { p_stock_id: id, p_cantidad: cantidad, p_motivo: motivo, p_observaciones: observaciones }, clave);

export const ajustarStock = (id, contada, motivo, observaciones, clave) =>
  guardar("inv_stock_ajuste", { p_stock_id: id, p_cantidad_contada: contada, p_motivo: motivo, p_observaciones: observaciones }, clave);

// Suma a la línea de ese artículo, ubicación y lugar; si no existe, la crea.
export const ingresarStock = (articuloId, ubicacionId, cantidad, lugarId, observaciones, clave) =>
  guardar("inv_stock_ingreso", {
    p_articulo_id: articuloId,
    p_ubicacion_id: ubicacionId,
    p_cantidad: cantidad,
    p_lugar_id: lugarId,
    p_observaciones: observaciones,
  }, clave);

// Solo admin. `cambios` lleva solo lo modificado: minimo y/o notas.
export const configurarStock = (id, cambios) =>
  guardar("inv_stock_configurar", { p_stock_id: id, p_cambios: cambios });

// Si en un remito se perdió algo de este artículo en el camino, cuánto se envió
// y cuánto llegó. Mapa remito_id → { numero, enviada, recibida }.
async function faltantesDe(remitoIds, articuloId) {
  if (remitoIds.length === 0) return new Map();
  const { data, error } = await supabase
    .from("inv_remitos")
    .select("id, numero, inv_remito_items(articulo_id, cantidad, cantidad_recibida)")
    .in("id", remitoIds);
  if (error) throw error;

  const faltantes = new Map();
  for (const r of data) {
    const items = r.inv_remito_items.filter((i) => i.articulo_id === articuloId);
    // En centésimos, para que las sumas con decimales den exactas.
    const sumar = (campo) => items.reduce((total, i) => total + Math.round(i[campo] * 100), 0) / 100;
    const enviada = sumar("cantidad");
    const recibida = sumar("cantidad_recibida");
    if (recibida < enviada) faltantes.set(r.id, { numero: r.numero, enviada, recibida });
  }
  return faltantes;
}

// Movimientos de una línea de stock (artículo + ubicación + lugar), del más
// nuevo al más viejo. El lugar va dentro de `cambios`.
export async function leerHistorialStock({ articulo_id, ubicacion_id, lugar_id }) {
  let consulta = supabase
    .from("inv_movimientos")
    .select("id, tipo, origen_id, destino_id, remito_id, cambios, motivo, observaciones, created_at, creado_por")
    .eq("articulo_id", articulo_id)
    .or(`origen_id.eq.${ubicacion_id},destino_id.eq.${ubicacion_id}`);
  consulta = lugar_id
    ? consulta.eq("cambios->>lugar_id", lugar_id)
    : consulta.is("cambios->>lugar_id", null);
  const [movimientos, perfiles] = await Promise.all([
    consulta.order("created_at", { ascending: false }),
    supabase.rpc("inv_nombres_perfiles"),
  ]);
  if (movimientos.error) throw movimientos.error;
  if (perfiles.error) throw perfiles.error;

  // Los traslados tienen origen y destino: la salida es de la línea del origen
  // y la entrada, de la del destino. La pérdida en el camino no cambió ninguna
  // línea (no tiene cantidad antes y después): se ve en la entrada.
  const propios = movimientos.data.filter((m) => {
    if (m.tipo === "TRASLADO_SALIDA") return m.origen_id === ubicacion_id;
    if (m.tipo === "TRASLADO_ENTRADA") return m.destino_id === ubicacion_id;
    return m.cambios?.cantidad?.antes !== undefined;
  });

  // Una llegada es una entrada con origen (la vuelta por rechazo o anulación no lo tiene).
  const esLlegada = (m) => m.tipo === "TRASLADO_ENTRADA" && Boolean(m.origen_id);
  const faltantes = await faltantesDe(
    [...new Set(propios.filter(esLlegada).map((m) => m.remito_id))],
    articulo_id,
  );

  // Con faltantes, las entradas de un mismo remito (el artículo pudo salir de
  // varias líneas) se juntan en una, para que "X de Y" corresponda a lo mostrado.
  const juntadas = new Map();
  const lista = [];
  for (const m of propios) {
    const faltante = esLlegada(m) ? faltantes.get(m.remito_id) : undefined;
    if (!faltante) {
      lista.push(m);
      continue;
    }
    const previa = juntadas.get(m.remito_id);
    if (!previa) {
      const entrada = { ...m, faltante };
      juntadas.set(m.remito_id, entrada);
      lista.push(entrada);
      continue;
    }
    const a = previa.cambios.cantidad;
    const b = m.cambios.cantidad;
    previa.cambios = {
      ...previa.cambios,
      cantidad: { antes: Math.min(a.antes, b.antes), despues: Math.max(a.despues, b.despues) },
    };
  }

  const persona = porId(perfiles.data);
  return lista.map((m) => ({
    ...m,
    quien: m.creado_por ? persona.get(m.creado_por)?.nombre ?? "Usuario sin perfil" : "Sin usuario",
  }));
}

// Los valores que hay hoy en la base, para la hoja "Listas" de las plantillas de importación.
// Solo lo activo: lo inactivo no se puede usar en una carga nueva.
export async function leerListasPlantillas() {
  const [catalogo, familias, subtipos, ubicaciones, lugares] = await Promise.all([
    leerTodo("inv_catalogo", "id, nombre, control, activo"),
    leerTodo("inv_familias", "id, nombre, prefijo, activo"),
    leerTodo("inv_subtipos", "id, nombre, familia_id, activo"),
    leerTodo("inv_ubicaciones", "id, codigo, nombre, activo"),
    leerTodo("inv_lugares", "id, nombre, ubicacion_id, activo"),
  ]);
  const familia = porId(familias);
  const ubicacion = porId(ubicaciones);
  const activos = (lista) => lista.filter((x) => x.activo).sort(porNombre);
  return {
    articulosUnidad: activos(catalogo.filter((a) => a.control === "unidad")),
    articulosCantidad: activos(catalogo.filter((a) => a.control === "cantidad")),
    familias: activos(familias),
    subtipos: activos(subtipos).map((s) => ({ ...s, familia: familia.get(s.familia_id)?.nombre ?? "" }))
      .sort((a, b) => a.familia.localeCompare(b.familia, "es") || a.nombre.localeCompare(b.nombre, "es")),
    ubicaciones: activos(ubicaciones),
    lugares: activos(lugares).map((l) => ({ ...l, ubicacion: ubicacion.get(l.ubicacion_id)?.nombre ?? "" }))
      .sort((a, b) => a.ubicacion.localeCompare(b.ubicacion, "es") || a.nombre.localeCompare(b.nombre, "es")),
  };
}
