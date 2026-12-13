// Descarga una tabla como Excel (.xlsx) o CSV. Cada columna: { titulo, ancho, tipo, valor(fila) }
// con tipo "texto" (por defecto), "numero" o "fecha" (el valor es "AAAA-MM-DD").
import { escribirExcel } from "./excel";
import { hoy } from "./formatos";

const vacio = (v) => v === null || v === undefined || v === "";

// Una fecha "AAAA-MM-DD" como fecha de Excel (a las 00:00 UTC, que es como las cuenta la librería).
const aFecha = (iso) => new Date(`${iso}T00:00:00Z`);

function celdaExcel(columna, fila) {
  const v = columna.valor(fila);
  if (vacio(v)) return null;
  if (columna.tipo === "numero") return { value: Number(v), type: Number };
  if (columna.tipo === "fecha") return { value: aFecha(v), type: Date, format: "dd/mm/yyyy" };
  // Siempre como texto: Excel no lo interpreta como fórmula aunque empiece con "=".
  return { value: String(v), type: String };
}

// En CSV no hay tipos: un texto que empieza con = + - @ lo toma como fórmula
// al abrirlo. Se le antepone una comilla para que quede como texto.
const PELIGROSO = /^[=+\-@\t\r]/;

function celdaCsv(columna, fila) {
  const v = columna.valor(fila);
  if (vacio(v)) return "";
  let texto;
  if (columna.tipo === "numero") texto = String(Number(v)).replace(".", ",");
  else if (columna.tipo === "fecha") texto = v.split("-").reverse().join("/");
  else {
    texto = String(v);
    if (PELIGROSO.test(texto)) texto = `'${texto}`;
  }
  return /[;"\r\n]/.test(texto) ? `"${texto.replace(/"/g, '""')}"` : texto;
}

function bajar(blob, nombreArchivo) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nombreArchivo;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export async function descargarTabla({ nombre, columnas, filas, formato }) {
  const archivo = `${nombre}-${hoy()}`;
  if (formato === "csv") {
    // Separador ";" y BOM, que es lo que el Excel en castellano espera para ver bien los acentos.
    const lineas = [
      columnas.map((c) => celdaCsv({ valor: () => c.titulo }, null)).join(";"),
      ...filas.map((f) => columnas.map((c) => celdaCsv(c, f)).join(";")),
    ];
    bajar(new Blob(["﻿", lineas.join("\r\n"), "\r\n"], { type: "text/csv;charset=utf-8" }), `${archivo}.csv`);
    return;
  }
  const datos = [
    columnas.map((c) => ({ value: c.titulo, fontWeight: "bold" })),
    ...filas.map((f) => columnas.map((c) => celdaExcel(c, f))),
  ];
  const excel = await escribirExcel(datos, {
    sheet: nombre.slice(0, 31),
    columns: columnas.map((c) => ({ width: c.ancho ?? 16 })),
    stickyRowsCount: 1,
  });
  bajar(await excel.toBlob(), `${archivo}.xlsx`);
}
