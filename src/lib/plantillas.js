// Plantillas de Excel para importar. Cada una tiene tres hojas:
//   Datos         la fila de títulos, vacía para completar (las columnas obligatorias, resaltadas)
//   Instrucciones qué va en cada columna
//   Listas        los valores válidos que hay hoy en la base (artículos, ubicaciones, lugares…)
// Las librerías de Excel no traen listas desplegables: la simulación de la importación frena
// lo que no coincida con estas listas.
// `clave` es el nombre de la columna que espera la función de importación de la base:
// la lectura del archivo (al importar) usa estas mismas definiciones.
import { escribirExcel, esFallaDeCarga, leerHoja, textoDeCelda } from "./excel";
import { hoy, normalizar } from "./formatos";

const SI_NO = ["Sí", "No"];
const FECHA = "Día/mes/año, por ejemplo 31/12/2026.";

export const PLANTILLAS = {
  equipos: {
    nombre: "Equipos",
    descripcion: "Equipos nuevos, de a uno por fila. Cada uno recibe su código CS-XXX-NNNN al cargarse.",
    archivo: "plantilla-equipos",
    columnas: [
      { clave: "articulo", titulo: "Artículo", obligatoria: true, ancho: 50, ayuda: "Nombre del catálogo (o un alias). Mirá la hoja Listas." },
      { clave: "ubicacion", titulo: "Ubicación", obligatoria: true, ancho: 22, ayuda: "Una de la hoja Listas." },
      { clave: "lugar", titulo: "Lugar", ancho: 32, ayuda: "Lugar dentro de esa ubicación (hoja Listas). Se puede dejar vacío." },
      { clave: "condicion", titulo: "Condición", obligatoria: true, ancho: 12, ayuda: "Nuevo o Usado." },
      { clave: "estado", titulo: "Estado", ancho: 18, ayuda: "Si queda vacío, Disponible." },
      { clave: "fabricante", titulo: "Fabricante", ancho: 22, ayuda: "Si queda vacío, se usa el del catálogo." },
      { clave: "numero_serie", titulo: "Nº de serie", ancho: 20, ayuda: "Si el artículo ya tiene esa serie, la fila se saltea." },
      { clave: "metros", titulo: "Metros", ancho: 10, ayuda: "Solo barreras y mangueras. Número con coma o punto, hasta 2 decimales, sin separador de miles." },
      { clave: "fecha_ult_mant", titulo: "Último mantenimiento", ancho: 22, ayuda: FECHA },
      { clave: "fecha_prox_mant", titulo: "Próximo mantenimiento", ancho: 22, ayuda: `${FECHA} Si se completa solo el último, el próximo se calcula con la frecuencia del catálogo.` },
      { clave: "codigo_anterior", titulo: "Código anterior", ancho: 18, ayuda: "Código de otro sistema o Excel anterior (opcional), solo para cruzar datos." },
      { clave: "notas", titulo: "Notas", ancho: 40, ayuda: "" },
    ],
    listas: (l) => [
      { titulo: "Artículo (por unidad)", ancho: 50, valores: l.articulosUnidad.map((a) => a.nombre) },
      { titulo: "Ubicación", ancho: 26, valores: l.ubicaciones.map((u) => u.nombre) },
      { titulo: "Lugar", ancho: 32, valores: l.lugares.map((x) => x.nombre) },
      { titulo: "…del lugar: su ubicación", ancho: 26, valores: l.lugares.map((x) => x.ubicacion) },
      { titulo: "Condición", valores: ["Nuevo", "Usado"] },
      { titulo: "Estado", valores: ["Disponible", "En uso", "En reparación", "Fuera de servicio"] },
    ],
  },
  stock: {
    nombre: "Stock",
    descripcion: "Líneas de stock por cantidad (artículo + ubicación + lugar). Una línea que ya existe se saltea: no suma.",
    archivo: "plantilla-stock",
    columnas: [
      { clave: "articulo", titulo: "Artículo", obligatoria: true, ancho: 50, ayuda: "Nombre del catálogo (o un alias). Mirá la hoja Listas." },
      { clave: "ubicacion", titulo: "Ubicación", obligatoria: true, ancho: 22, ayuda: "Una de la hoja Listas." },
      { clave: "lugar", titulo: "Lugar", ancho: 32, ayuda: "Lugar dentro de esa ubicación (hoja Listas). Se puede dejar vacío." },
      { clave: "cantidad", titulo: "Cantidad", obligatoria: true, ancho: 12, ayuda: "Mayor que cero. Con coma o punto, hasta 2 decimales; en artículos por unidad, entera." },
      { clave: "minimo", titulo: "Mínimo", ancho: 12, ayuda: "Stock mínimo para avisar. Se puede dejar vacío." },
      { clave: "notas", titulo: "Notas", ancho: 40, ayuda: "" },
    ],
    listas: (l) => [
      { titulo: "Artículo (por cantidad)", ancho: 50, valores: l.articulosCantidad.map((a) => a.nombre) },
      { titulo: "Ubicación", ancho: 26, valores: l.ubicaciones.map((u) => u.nombre) },
      { titulo: "Lugar", ancho: 32, valores: l.lugares.map((x) => x.nombre) },
      { titulo: "…del lugar: su ubicación", ancho: 26, valores: l.lugares.map((x) => x.ubicacion) },
    ],
  },
  catalogo: {
    nombre: "Catálogo",
    descripcion: "Artículos nuevos, con sus familias, subtipos y alias. Un artículo que ya existe no se modifica: solo se le agregan alias.",
    archivo: "plantilla-catalogo",
    columnas: [
      { clave: "nombre", titulo: "Nombre", obligatoria: true, ancho: 50, ayuda: "Nombre estándar del artículo." },
      { clave: "familia", titulo: "Familia", obligatoria: true, ancho: 22, ayuda: "Una de la hoja Listas, o una nueva (entonces completá su prefijo)." },
      { clave: "prefijo", titulo: "Prefijo", ancho: 10, ayuda: "Solo para una familia nueva: 3 letras mayúsculas, usadas en el código del equipo." },
      { clave: "subtipo", titulo: "Subtipo", ancho: 22, ayuda: "Opcional. Si no existe en la familia, se crea." },
      { clave: "fabricante", titulo: "Fabricante", ancho: 22, ayuda: "" },
      { clave: "modelo", titulo: "Modelo", ancho: 22, ayuda: "" },
      { clave: "capacidad", titulo: "Capacidad", ancho: 14, ayuda: "" },
      { clave: "unidad", titulo: "Unidad", ancho: 10, ayuda: "u, m, l o kg. Obligatoria si se controla por cantidad; por unidad es u." },
      { clave: "control", titulo: "Control", obligatoria: true, ancho: 12, ayuda: "unidad (equipos con código) o cantidad (stock)." },
      { clave: "lleva_mantenimiento", titulo: "Lleva mantenimiento", ancho: 20, ayuda: "Sí o No. Si hay frecuencia, se entiende que sí." },
      { clave: "frecuencia_mant_dias", titulo: "Frecuencia (días)", ancho: 18, ayuda: "Número entero de días entre mantenimientos." },
      { clave: "alias", titulo: "Alias", ancho: 40, ayuda: "Otros nombres del artículo, separados por punto y coma (;)." },
    ],
    listas: (l) => [
      { titulo: "Familia", ancho: 28, valores: l.familias.map((f) => f.nombre) },
      { titulo: "…de la familia: su prefijo", valores: l.familias.map((f) => f.prefijo) },
      { titulo: "Subtipo", ancho: 32, valores: l.subtipos.map((s) => s.nombre) },
      { titulo: "…del subtipo: su familia", ancho: 28, valores: l.subtipos.map((s) => s.familia) },
      { titulo: "Control", valores: ["unidad", "cantidad"] },
      { titulo: "Unidad", valores: ["u", "m", "l", "kg"] },
      { titulo: "Lleva mantenimiento", valores: SI_NO },
    ],
  },
  ubicaciones: {
    nombre: "Ubicaciones y lugares",
    descripcion: "Una fila por lugar; una ubicación sin lugares va en una fila con el lugar vacío.",
    archivo: "plantilla-ubicaciones-y-lugares",
    columnas: [
      { clave: "codigo", titulo: "Código", obligatoria: true, ancho: 12, ayuda: "Código de la ubicación (SF, BA, SL…). Identifica a la ubicación." },
      { clave: "nombre", titulo: "Nombre", ancho: 28, ayuda: "Obligatorio en una ubicación nueva (alcanza con la primera fila). Con otro nombre que el cargado, da error." },
      { clave: "tipo", titulo: "Tipo", ancho: 10, ayuda: "base o barco. Si queda vacío, base." },
      { clave: "lugar", titulo: "Lugar", ancho: 32, ayuda: "Depósito, contenedor, estante… Se puede dejar vacío." },
    ],
    listas: (l) => [
      { titulo: "Código", valores: l.ubicaciones.map((u) => u.codigo) },
      { titulo: "…de la ubicación: su nombre", ancho: 28, valores: l.ubicaciones.map((u) => u.nombre) },
      { titulo: "Lugar", ancho: 32, valores: l.lugares.map((x) => x.nombre) },
      { titulo: "…del lugar: su ubicación", ancho: 26, valores: l.lugares.map((x) => x.ubicacion) },
      { titulo: "Tipo", valores: ["base", "barco"] },
    ],
  },
};

// Las fechas de mantenimiento no tienen plantilla: se sube la exportación de equipos tal cual.
// Se leen solo estas tres columnas (el resto se ignora) y, si no hay hoja "Datos", la primera hoja.
PLANTILLAS.fechas = {
  nombre: "Fechas de mantenimiento",
  descripcion: "Completa las fechas vacías de equipos que ya existen. Se sube la exportación de equipos (pantalla Equipos, botón Excel) con las fechas completadas.",
  sinPlantilla: true,
  tolerante: true,
  columnas: [
    { clave: "codigo", titulo: "Código", obligatoria: true },
    { clave: "fecha_ult_mant", titulo: "Último mantenimiento", obligatoria: true },
    { clave: "fecha_prox_mant", titulo: "Próximo mantenimiento", obligatoria: true },
  ],
};

// Orden recomendado: cada paso usa lo que cargó el anterior.
export const ORDEN_IMPORTACION = [
  { tipo: "ubicaciones", detalle: "las ubicaciones y sus lugares" },
  { tipo: "catalogo", detalle: "los artículos, con sus familias, subtipos y alias" },
  { tipo: "equipos", detalle: "los equipos (usan artículos, ubicaciones y lugares)" },
  { tipo: "stock", detalle: "las líneas de stock (usan artículos, ubicaciones y lugares)" },
  { tipo: "fechas", detalle: "las fechas de mantenimiento de equipos que ya existen" },
];

export const MAXIMO_FILAS = 2000;

export class ErrorArchivo extends Error {}
const MENSAJE_RECARGAR = "No se pudo cargar el lector de Excel: puede haber una versión nueva de la app. Recargá la página e intentá de nuevo."

const NEGRITA = { fontWeight: "bold" };
const OBLIGATORIA = { fontWeight: "bold", backgroundColor: "#C8E0DC" };

function hojaDatos(p) {
  return {
    sheet: "Datos",
    data: [p.columnas.map((c) => ({ value: c.titulo, ...(c.obligatoria ? OBLIGATORIA : NEGRITA) }))],
    columns: p.columnas.map((c) => ({ width: c.ancho })),
    stickyRowsCount: 1,
  };
}

function hojaInstrucciones(p) {
  const fila = (...celdas) => celdas.map((value) => (value === "" ? null : { value, type: String }));
  const titulo = (value) => ({ value, fontWeight: "bold" });
  return {
    sheet: "Instrucciones",
    data: [
      [titulo(p.nombre)],
      fila(p.descripcion),
      fila("Completá la hoja Datos desde la segunda fila, sin tocar los títulos. Las columnas resaltadas son obligatorias."),
      fila("La importación solo agrega: nunca modifica ni borra lo que ya está cargado."),
      fila("Primero se simula y se muestra lo que pasaría; si una sola fila tiene error, no se carga ninguna."),
      fila("Los valores tienen que coincidir con la hoja Listas (da lo mismo mayúsculas, minúsculas y acentos)."),
      fila(""),
      [titulo("Columna"), titulo("Obligatoria"), titulo("Qué va")],
      ...p.columnas.map((c) => fila(c.titulo, c.obligatoria ? "Sí" : "No", c.ayuda)),
    ],
    columns: [{ width: 26 }, { width: 12 }, { width: 110 }],
  };
}

function hojaListas(p, listas) {
  const columnas = p.listas(listas);
  const largo = Math.max(1, ...columnas.map((c) => c.valores.length));
  const data = [
    columnas.map((c) => ({ value: c.titulo, ...NEGRITA })),
    ...Array.from({ length: largo }, (_, i) =>
      columnas.map((c) => (c.valores[i] === undefined ? null : { value: String(c.valores[i]), type: String }))),
  ];
  return {
    sheet: "Listas",
    data,
    columns: columnas.map((c) => ({ width: c.ancho ?? 24 })),
    stickyRowsCount: 1,
  };
}

// Arma la plantilla con los valores actuales de la base y la descarga.
export async function descargarPlantilla(tipo, listas) {
  const p = PLANTILLAS[tipo];
  const excel = await escribirExcel([hojaDatos(p), hojaInstrucciones(p), hojaListas(p, listas)]);
  const url = URL.createObjectURL(await excel.toBlob());
  const a = document.createElement("a");
  a.href = url;
  a.download = `${p.archivo}-${hoy()}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// Lee el archivo elegido y devuelve las filas listas para la base: [{ fila, <clave>: texto, … }].
// "fila" es el número de fila en el Excel (la primera de datos es la 2). Las filas vacías se saltean.
// Falla con ErrorArchivo (con un mensaje para mostrar) si el archivo no se puede usar.
export async function leerArchivo(archivo, tipo) {
  const p = PLANTILLAS[tipo];
  let hoja;
  try {
    hoja = await leerHoja(archivo, "Datos");
  } catch (falla) {
    if (esFallaDeCarga(falla)) throw new ErrorArchivo(MENSAJE_RECARGAR);
    let primera;
    try {
      primera = await leerHoja(archivo);
    } catch (falla2) {
      if (esFallaDeCarga(falla2)) throw new ErrorArchivo(MENSAJE_RECARGAR);
      throw new ErrorArchivo("No se pudo leer el archivo. Tiene que ser un Excel (.xlsx).");
    }
    if (!p.tolerante) throw new ErrorArchivo('El archivo no tiene una hoja llamada "Datos". Usá la plantilla.');
    hoja = primera;
  }

  const [cabecera = [], ...cuerpo] = hoja;
  const titulos = cabecera.map((c) => textoDeCelda(c));
  const normalizados = titulos.map(normalizar);
  const indice = new Map();
  for (const c of p.columnas) {
    const i = normalizados.indexOf(normalizar(c.titulo));
    if (i >= 0) indice.set(c.clave, i);
  }

  const faltan = p.columnas.filter((c) => c.obligatoria && !indice.has(c.clave));
  if (faltan.length > 0) {
    const s = faltan.length > 1 ? "s" : "";
    throw new ErrorArchivo(`Falta${s ? "n" : ""} la${s} columna${s} ${faltan.map((c) => c.titulo).join(", ")} en la primera fila.${p.sinPlantilla ? "" : " Usá la plantilla."}`);
  }
  const usados = new Set(indice.values());
  const ajenas = titulos.filter((t, i) => t !== "" && !usados.has(i));
  if (!p.tolerante && ajenas.length > 0) {
    throw new ErrorArchivo(`Estas columnas no son de la plantilla: ${ajenas.join(", ")}. Usá la plantilla.`);
  }

  const filas = [];
  cuerpo.forEach((celdas, i) => {
    const fila = { fila: i + 2 };
    let hayDatos = false;
    for (const [clave, col] of indice) {
      fila[clave] = textoDeCelda(celdas[col]);
      if (fila[clave] !== "") hayDatos = true;
    }
    if (hayDatos) filas.push(fila);
  });

  if (filas.length === 0) throw new ErrorArchivo("El archivo no tiene filas para importar.");
  if (filas.length > MAXIMO_FILAS) {
    throw new ErrorArchivo(`El archivo tiene ${filas.length} filas y el máximo es ${MAXIMO_FILAS}: dividilo en partes.`);
  }
  return { filas, ignoradas: p.tolerante ? ajenas : [] };
}
