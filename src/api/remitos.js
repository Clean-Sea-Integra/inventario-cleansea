import { supabase } from "../lib/supabase";
import { guardar } from "./guardar";
import { leerTodo } from "./inventario";

// Un remito pendiente está atrasado si lleva más de estos días sin cerrarse.
export const DIAS_ATRASO = 7;
const DIA = 24 * 60 * 60 * 1000;

const COLUMNAS = "id, numero, origen_id, destino_id, transportista, estado, created_at";

const porId = (filas) => new Map(filas.map((f) => [f.id, f]));
const porNombre = (a, b) => a.nombre.localeCompare(b.nombre, "es");

// Días corridos entre el día de emisión y hoy, en hora argentina: el mismo criterio que el Tablero (la base
// cuenta fechas, no horas), para que un remito no diga 7 días en un lado y 8 en el otro.
const diaArgentino = (fecha) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(fecha);
export function diasDesde(emitido) {
  return Math.round((Date.parse(diaArgentino(new Date())) - Date.parse(diaArgentino(new Date(emitido)))) / DIA);
}

function antiguedad({ estado, created_at }) {
  const dias = diasDesde(created_at);
  return { dias, atrasado: estado === "Emitido" && dias > DIAS_ATRASO };
}

// Primero los pendientes, del más viejo al más nuevo; después el resto, del
// más nuevo al más viejo.
function pendientesPrimero(a, b) {
  const pa = a.estado === "Emitido";
  const pb = b.estado === "Emitido";
  if (pa !== pb) return pa ? -1 : 1;
  const orden = a.created_at.localeCompare(b.created_at) || a.numero.localeCompare(b.numero, "es", { numeric: true });
  return pa ? orden : -orden;
}

// Todos los remitos con los nombres de las ubicaciones y cuánto lleva cada uno.
export async function leerRemitos() {
  const [remitos, ubicaciones, perfiles] = await Promise.all([
    leerTodo("inv_remitos", `${COLUMNAS}, creado_por, cerrado_por, fecha_cierre, motivo, inv_remito_items(equipo_id)`),
    leerTodo("inv_ubicaciones", "id, nombre"),
    supabase.rpc("inv_nombres_perfiles"),
  ]);
  if (perfiles.error) throw perfiles.error;
  const ubicacion = porId(ubicaciones);
  const persona = porId(perfiles.data);
  const quien = (id) => (id ? persona.get(id)?.nombre ?? "Usuario sin perfil" : "Sin usuario");

  return {
    remitos: remitos
      .map(({ inv_remito_items: items, ...r }) => {
        const equipos = items.filter((i) => i.equipo_id).length;
        return {
          ...r,
          ...antiguedad(r),
          origen: ubicacion.get(r.origen_id)?.nombre ?? "",
          destino: ubicacion.get(r.destino_id)?.nombre ?? "",
          equipos,
          lineas: items.length - equipos,
          items: items.length,
          emisor: quien(r.creado_por),
          cerradoPor: r.fecha_cierre ? quien(r.cerrado_por) : "",
        };
      })
      .sort(pendientesPrimero),
    ubicaciones: [...ubicaciones].sort(porNombre),
  };
}

// Un remito por su número, con sus ítems, o null si no existe.
export async function leerRemito(numero) {
  const { data: remito, error } = await supabase
    .from("inv_remitos")
    .select(`${COLUMNAS}, observaciones, creado_por, cerrado_por, fecha_cierre, motivo, lugar_destino_id, observaciones_cierre`)
    .eq("numero", numero)
    .maybeSingle();
  if (error) throw error;
  if (!remito) return null;

  const [items, catalogo, ubicaciones, lugares, perfiles] = await Promise.all([
    supabase
      .from("inv_remito_items")
      .select("id, equipo_id, articulo_id, cantidad, recibido, cantidad_recibida, inv_equipos(codigo, articulo_id), inv_stock(lugar_id)")
      .eq("remito_id", remito.id),
    leerTodo("inv_catalogo", "id, nombre, unidad_medida"),
    leerTodo("inv_ubicaciones", "id, nombre"),
    leerTodo("inv_lugares", "id, nombre, ubicacion_id, activo"),
    supabase.rpc("inv_nombres_perfiles"),
  ]);
  if (items.error) throw items.error;
  if (perfiles.error) throw perfiles.error;

  const articulo = porId(catalogo);
  const ubicacion = porId(ubicaciones);
  const lugar = porId(lugares);
  const persona = porId(perfiles.data);
  const quien = (id) => (id ? persona.get(id)?.nombre ?? "Usuario sin perfil" : "Sin usuario");

  return {
    ...remito,
    ...antiguedad(remito),
    origen: ubicacion.get(remito.origen_id)?.nombre ?? "",
    destino: ubicacion.get(remito.destino_id)?.nombre ?? "",
    lugarDestino: lugar.get(remito.lugar_destino_id)?.nombre ?? "",
    // Para elegir al confirmar.
    lugaresDestino: lugares.filter((l) => l.activo && l.ubicacion_id === remito.destino_id).sort(porNombre),
    emisor: quien(remito.creado_por),
    cerradoPor: remito.fecha_cierre ? quien(remito.cerrado_por) : "",
    equipos: items.data
      .filter((i) => i.equipo_id)
      .map((i) => ({
        id: i.id,
        codigo: i.inv_equipos.codigo,
        articulo: articulo.get(i.inv_equipos.articulo_id)?.nombre ?? "",
        recibido: i.recibido,
      }))
      .sort((a, b) => a.codigo.localeCompare(b.codigo)),
    stock: items.data
      .filter((i) => !i.equipo_id)
      .map((i) => ({
        id: i.id,
        articulo: articulo.get(i.articulo_id)?.nombre ?? "",
        unidad: articulo.get(i.articulo_id)?.unidad_medida ?? "",
        lugar: lugar.get(i.inv_stock?.lugar_id)?.nombre ?? "",
        enviada: Number(i.cantidad),
        recibida: i.cantidad_recibida === null ? null : Number(i.cantidad_recibida),
      }))
      .sort((a, b) => a.articulo.localeCompare(b.articulo, "es") || a.lugar.localeCompare(b.lugar, "es")),
  };
}

// Devuelve el remito emitido (con su número).
export function emitirRemito({ origen, destino, items, transportista, observaciones }, clave) {
  return guardar("inv_remito_emitir", {
    p_origen_id: origen,
    p_destino_id: destino,
    p_items: items,
    p_transportista: transportista,
    p_observaciones: observaciones,
  }, clave);
}

// Cierre de un remito: la base valida el permiso, mueve y registra.
// `recibidos` lleva solo lo que no llegó completo.
export const confirmarRemito = (id, { recibidos, motivo, lugar, observaciones }, clave) =>
  guardar("inv_remito_confirmar", {
    p_remito_id: id,
    p_recibidos: recibidos,
    p_motivo: motivo,
    p_lugar_destino_id: lugar,
    p_observaciones: observaciones,
  }, clave);

export const rechazarRemito = (id, motivo, observaciones, clave) =>
  guardar("inv_remito_rechazar", { p_remito_id: id, p_motivo: motivo, p_observaciones: observaciones }, clave);

export const anularRemito = (id, motivo, observaciones, clave) =>
  guardar("inv_remito_anular", { p_remito_id: id, p_motivo: motivo, p_observaciones: observaciones }, clave);
