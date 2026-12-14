"""Genera el SQL de carga inicial del inventario a partir de los CSV normalizados.

Uso (desde la raíz del repo):
    python -I scripts/migracion_excel/generar_carga.py <carpeta_csv> <archivo_salida.sql>

Ejemplo:
    python -I scripts/migracion_excel/generar_carga.py \
        ..\\datos-inventario\\normalizado ..\\datos-inventario\\carga\\carga.sql

- Lee los CSV 01 a 09 (el 10 es solo para revisar y no se usa).
- Antes de generar, valida todo. Si encuentra un problema, no escribe nada y lista los errores.
- El SQL resultante tiene datos reales: se niega a escribirlo dentro del repo (que es público).
- La carga va en una transacción, frena si ya hay datos y al final controla las cantidades.
- La carga inicial no deja historial: el historial arranca con el uso real.
- Ubicaciones: no las inserta (vienen de la migración 03); solo valida que existan.
- Unidad del stock: no se carga (vive en inv_catalogo); solo se controla que coincida.
"""
import csv
import datetime
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
ESTADOS = ("Disponible", "En uso", "En reparación", "Fuera de servicio")
CONDICIONES = ("Nuevo", "Usado")
UNIDADES = ("u", "m", "l", "kg")
CONTROLES = ("unidad", "cantidad")
RE_CODIGO = re.compile(r"CS-([A-Z]{3})-(\d{4})")

errores = []


def error(*partes):
    errores.append(" ".join(str(p) for p in partes))


def norm(s):
    """Misma normalización que los índices únicos de la base."""
    return re.sub(r"\s+", " ", (s or "").strip()).lower()


def leer(carpeta, nombre, columnas):
    ruta = carpeta / nombre
    if not ruta.exists():
        error(f"Falta el archivo {nombre}")
        return []
    with open(ruta, encoding="utf-8-sig", newline="") as f:
        filas = list(csv.DictReader(f))
    faltan = [c for c in columnas if filas and c not in filas[0]]
    if faltan:
        error(f"{nombre}: faltan columnas {faltan}")
        return []
    return [{k: (v or "").strip() for k, v in fila.items()} for fila in filas]


def numero(texto, donde):
    try:
        return float(texto.replace(",", "."))
    except ValueError:
        error(f"{donde}: '{texto}' no es un número")
        return None


def lit(valor):
    """Literal SQL de texto, o NULL si está vacío."""
    if valor is None or valor == "":
        return "NULL"
    return "'" + str(valor).replace("'", "''") + "'"


def num_sql(x):
    if x is None:
        return "NULL"
    return f"'{int(x)}'" if x == int(x) else f"'{x}'"


def dentro_del_repo(ruta):
    ruta = ruta.resolve()
    return ruta == REPO or REPO in ruta.parents


def validar_y_preparar(carpeta):
    ub = leer(carpeta, "01_ubicaciones.csv", ["codigo", "nombre"])
    lu = leer(carpeta, "02_lugares.csv", ["ubicacion_codigo", "nombre"])
    fa = leer(carpeta, "03_familias.csv", ["prefijo", "nombre"])
    su = leer(carpeta, "04_subtipos.csv", ["familia_prefijo", "nombre"])
    ca = leer(carpeta, "05_catalogo.csv", ["nombre", "prefijo", "subtipo", "fabricante", "modelo", "capacidad",
                                           "unidad", "control", "lleva_mantenimiento", "frecuencia_mant_dias"])
    al = leer(carpeta, "06_alias.csv", ["articulo", "alias"])
    eq = leer(carpeta, "07_equipos.csv", ["codigo", "codigo_anterior", "articulo", "fabricante", "ubicacion", "lugar",
                                          "estado", "condicion", "numero_serie", "metros", "fecha_prox_mant", "notas"])
    st = leer(carpeta, "08_stock.csv", ["articulo", "ubicacion", "lugar", "cantidad", "unidad", "notas",
                                        "codigos_anteriores"])
    co = leer(carpeta, "09_contadores.csv", ["prefijo", "ultimo_numero"])
    if errores:
        return None

    # Ubicaciones: solo para validar referencias (vienen de la migración 03).
    ubic = {u["codigo"] for u in ub}

    # Lugares: (ubicación, nombre normalizado) -> nombre canónico.
    lugares = {}
    for l in lu:
        if l["ubicacion_codigo"] not in ubic:
            error("Lugar con ubicación inexistente:", l["ubicacion_codigo"], l["nombre"])
        clave = (l["ubicacion_codigo"], norm(l["nombre"]))
        if clave in lugares:
            error("Lugar repetido:", clave)
        lugares[clave] = l["nombre"]

    # Familias.
    familias = {}
    nombres_fam = set()
    for f in fa:
        if not re.fullmatch(r"[A-Z]{3}", f["prefijo"]):
            error("Prefijo inválido:", f["prefijo"])
        if f["prefijo"] in familias or norm(f["nombre"]) in nombres_fam:
            error("Familia repetida:", f["prefijo"], f["nombre"])
        familias[f["prefijo"]] = f["nombre"]
        nombres_fam.add(norm(f["nombre"]))

    # Subtipos: (prefijo, nombre normalizado) -> nombre canónico.
    subtipos = {}
    for s in su:
        if s["familia_prefijo"] not in familias:
            error("Subtipo de familia inexistente:", s["familia_prefijo"], s["nombre"])
        clave = (s["familia_prefijo"], norm(s["nombre"]))
        if clave in subtipos:
            error("Subtipo repetido:", clave)
        subtipos[clave] = s["nombre"]

    # Catálogo: nombre normalizado -> fila (con subtipo canónico).
    catalogo = {}
    for c in ca:
        k = norm(c["nombre"])
        if k in catalogo:
            error("Artículo repetido:", c["nombre"])
        if c["prefijo"] not in familias:
            error("Artículo de familia inexistente:", c["nombre"], c["prefijo"])
        if c["subtipo"]:
            canon = subtipos.get((c["prefijo"], norm(c["subtipo"])))
            if canon is None:
                error("Subtipo que no es de la familia del artículo:", c["nombre"], c["subtipo"])
            c["subtipo"] = canon or c["subtipo"]
        if c["unidad"] not in UNIDADES:
            error("Unidad inválida:", c["nombre"], c["unidad"])
        if c["control"] not in CONTROLES:
            error("Control inválido:", c["nombre"], c["control"])
        if c["lleva_mantenimiento"] not in ("True", "False"):
            error("lleva_mantenimiento inválido:", c["nombre"], c["lleva_mantenimiento"])
        lleva = c["lleva_mantenimiento"] == "True"
        frec = c["frecuencia_mant_dias"]
        if lleva != (frec != ""):
            error("Mantenimiento y frecuencia no coinciden:", c["nombre"])
        if frec and not (frec.isdigit() and int(frec) > 0):
            error("Frecuencia inválida:", c["nombre"], frec)
        catalogo[k] = c

    # Alias: se descartan repetidos que apuntan al mismo artículo.
    alias = {}
    for a in al:
        art = catalogo.get(norm(a["articulo"]))
        if art is None:
            error("Alias de artículo inexistente:", a["articulo"])
            continue
        k = norm(a["alias"])
        if k in alias and norm(alias[k][0]) != norm(art["nombre"]):
            error("Alias que apunta a dos artículos:", a["alias"])
        alias.setdefault(k, (art["nombre"], a["alias"]))
    alias_desc = len(al) - len(alias)

    # Equipos.
    maximo = defaultdict(int)
    codigos = Counter(e["codigo"] for e in eq)
    for cod, n in codigos.items():
        if n > 1:
            error("Código de equipo repetido:", cod)
    for e in eq:
        m = RE_CODIGO.fullmatch(e["codigo"])
        if not m:
            error("Código de equipo mal formado:", e["codigo"])
            continue
        maximo[m[1]] = max(maximo[m[1]], int(m[2]))
        art = catalogo.get(norm(e["articulo"]))
        if art is None:
            error("Equipo con artículo inexistente:", e["codigo"], e["articulo"])
            continue
        e["articulo"] = art["nombre"]
        if art["control"] != "unidad":
            error("Equipo de un artículo por cantidad:", e["codigo"], art["nombre"])
        if art["prefijo"] != m[1]:
            error("Prefijo del código distinto de la familia del artículo:", e["codigo"], art["prefijo"])
        if e["ubicacion"] not in ubic:
            error("Equipo con ubicación inexistente:", e["codigo"], e["ubicacion"])
        if e["lugar"]:
            canon = lugares.get((e["ubicacion"], norm(e["lugar"])))
            if canon is None:
                error("Equipo con lugar que no es de su ubicación:", e["codigo"], e["lugar"])
            e["lugar"] = canon or e["lugar"]
        if e["estado"] not in ESTADOS:
            error("Estado inválido:", e["codigo"], e["estado"])
        if e["condicion"] not in CONDICIONES:
            error("Condición inválida:", e["codigo"], e["condicion"])
        e["metros_n"] = numero(e["metros"], f"Metros de {e['codigo']}") if e["metros"] else None
        if e["metros_n"] is not None and e["metros_n"] <= 0:
            error("Metros no positivos:", e["codigo"], e["metros"])
        if e["fecha_prox_mant"]:
            try:
                datetime.date.fromisoformat(e["fecha_prox_mant"])
            except ValueError:
                error("Fecha inválida:", e["codigo"], e["fecha_prox_mant"])

    # Stock.
    lineas = Counter()
    for s in st:
        donde = f"Stock {s['articulo']} en {s['ubicacion']}"
        art = catalogo.get(norm(s["articulo"]))
        if art is None:
            error(donde, ": artículo inexistente")
            continue
        s["articulo"] = art["nombre"]
        if art["control"] != "cantidad":
            error(donde, ": el artículo es por unidad")
        if s["unidad"] != art["unidad"]:
            error(donde, f": unidad '{s['unidad']}' distinta del catálogo '{art['unidad']}'")
        if s["ubicacion"] not in ubic:
            error(donde, ": ubicación inexistente")
        if s["lugar"]:
            canon = lugares.get((s["ubicacion"], norm(s["lugar"])))
            if canon is None:
                error(donde, f": el lugar '{s['lugar']}' no es de esa ubicación")
            s["lugar"] = canon or s["lugar"]
        s["cantidad_n"] = numero(s["cantidad"], donde)
        if s["cantidad_n"] is not None and s["cantidad_n"] < 0:
            error(donde, ": cantidad negativa")
        s["codigos"] = [x.strip() for x in s["codigos_anteriores"].split(",") if x.strip()]
        for x in s["codigos"]:
            if not RE_CODIGO.fullmatch(x):
                error(donde, f": código anterior mal formado '{x}'")
        lineas[(art["nombre"], s["ubicacion"], norm(s["lugar"]))] += 1
    for k, n in lineas.items():
        if n > 1:
            error("Línea de stock repetida:", k)

    # Contadores: uno por familia (0 si no tiene equipos).
    contadores = {p: 0 for p in familias}
    for c in co:
        if c["prefijo"] not in familias:
            error("Contador de prefijo inexistente:", c["prefijo"])
        if not c["ultimo_numero"].isdigit():
            error("Contador inválido:", c["prefijo"], c["ultimo_numero"])
            continue
        contadores[c["prefijo"]] = int(c["ultimo_numero"])
    for p, n in maximo.items():
        if contadores.get(p, 0) < n:
            error(f"El contador de {p} ({contadores.get(p, 0)}) es menor que su código más alto ({n})")

    return dict(lu=lu, fa=fa, su=su, ca=ca, alias=list(alias.values()), alias_desc=alias_desc,
                eq=eq, st=st, contadores=contadores)


def generar_sql(d, origen):
    L = []
    w = L.append
    esperado = {
        "inv_lugares": len(d["lu"]),
        "inv_familias": len(d["fa"]),
        "inv_subtipos": len(d["su"]),
        "inv_catalogo": len(d["ca"]),
        "inv_alias": len(d["alias"]),
        "inv_equipos": len(d["eq"]),
        "inv_stock": len(d["st"]),
        "inv_contadores": len(d["contadores"]),
    }
    con_subtipo = sum(1 for c in d["ca"] if c["subtipo"])
    eq_con_lugar = sum(1 for e in d["eq"] if e["lugar"])
    st_con_lugar = sum(1 for s in d["st"] if s["lugar"])

    w("-- =====================================================================")
    w("-- Carga inicial del inventario Clean Sea")
    w(f"-- Generado por scripts/migracion_excel/generar_carga.py el {datetime.datetime.now():%Y-%m-%d %H:%M}")
    w(f"-- Origen: {origen}")
    w("-- CONTIENE DATOS REALES: no subir al repo (es público).")
    w("-- Ejecutar en el SQL Editor de Supabase. Todo o nada: si algo falla, no queda nada cargado.")
    w("-- Si ya hay datos, frena. Para recargar: inv_pruebas_resetear('BORRAR TODO') (solo en la base de pruebas).")
    w("-- =====================================================================")
    w("")
    w("begin;")
    w("")
    w("-- 0. Frena si ya hay algo cargado.")
    w("do $$")
    w("begin")
    w("  if exists (select 1 from public.inv_lugares) or exists (select 1 from public.inv_familias)")
    w("     or exists (select 1 from public.inv_subtipos) or exists (select 1 from public.inv_catalogo)")
    w("     or exists (select 1 from public.inv_alias) or exists (select 1 from public.inv_equipos)")
    w("     or exists (select 1 from public.inv_stock) or exists (select 1 from public.inv_contadores) then")
    w("    raise exception 'Ya hay datos cargados. Para recargar, primero inv_pruebas_resetear(''BORRAR TODO'') (solo en la base de pruebas).';")
    w("  end if;")
    w("end $$;")
    w("")

    def bloque(titulo, encabezado, filas, cola):
        w(f"-- {titulo}")
        w(encabezado)
        w("from (values")
        w(",\n".join("  (" + ", ".join(f) + ")" for f in filas))
        w(cola)
        w("")

    bloque(f"1. Lugares ({len(d['lu'])})",
           "insert into public.inv_lugares (ubicacion_id, nombre)\nselect u.id, v.nombre",
           [[lit(l["ubicacion_codigo"]), lit(l["nombre"])] for l in d["lu"]],
           ") as v(ubicacion, nombre)\njoin public.inv_ubicaciones u on u.empresa = 'cleansea' and u.codigo = v.ubicacion;")

    w(f"-- 2. Familias ({len(d['fa'])})")
    w("insert into public.inv_familias (prefijo, nombre) values")
    w(",\n".join(f"  ({lit(f['prefijo'])}, {lit(f['nombre'])})" for f in d["fa"]) + ";")
    w("")

    bloque(f"3. Subtipos ({len(d['su'])})",
           "insert into public.inv_subtipos (familia_id, nombre)\nselect f.id, v.nombre",
           [[lit(s["familia_prefijo"]), lit(s["nombre"])] for s in d["su"]],
           ") as v(prefijo, nombre)\njoin public.inv_familias f on f.empresa = 'cleansea' and f.prefijo = v.prefijo;")

    bloque(f"4. Catálogo ({len(d['ca'])})",
           "insert into public.inv_catalogo (nombre, familia_id, subtipo_id, fabricante, modelo, capacidad,\n"
           "                                 unidad_medida, control, lleva_mantenimiento, frecuencia_mant_dias)\n"
           "select v.nombre, f.id, s.id, v.fabricante, v.modelo, v.capacidad,\n"
           "       v.unidad, v.control, v.lleva::boolean, v.frecuencia::integer",
           [[lit(c["nombre"]), lit(c["prefijo"]), lit(c["subtipo"]), lit(c["fabricante"]), lit(c["modelo"]),
             lit(c["capacidad"]), lit(c["unidad"]), lit(c["control"]),
             "'true'" if c["lleva_mantenimiento"] == "True" else "'false'", lit(c["frecuencia_mant_dias"])]
            for c in d["ca"]],
           ") as v(nombre, prefijo, subtipo, fabricante, modelo, capacidad, unidad, control, lleva, frecuencia)\n"
           "join public.inv_familias f on f.empresa = 'cleansea' and f.prefijo = v.prefijo\n"
           "left join public.inv_subtipos s on s.familia_id = f.id and s.nombre = v.subtipo;")

    bloque(f"5. Alias ({len(d['alias'])})",
           "insert into public.inv_alias (articulo_id, alias)\nselect c.id, v.alias",
           [[lit(art), lit(a)] for art, a in d["alias"]],
           ") as v(articulo, alias)\njoin public.inv_catalogo c on c.empresa = 'cleansea' and c.nombre = v.articulo;")

    bloque(f"6. Equipos ({len(d['eq'])})",
           "insert into public.inv_equipos (codigo, codigo_anterior, articulo_id, fabricante, ubicacion_id, lugar_id,\n"
           "                                estado, condicion, numero_serie, metros, fecha_prox_mant, notas)\n"
           "select v.codigo, v.codigo_anterior, c.id, v.fabricante, u.id, l.id,\n"
           "       v.estado, v.condicion, v.numero_serie, v.metros::numeric, v.fecha_prox::date, v.notas",
           [[lit(e["codigo"]), lit(e["codigo_anterior"]), lit(e["articulo"]), lit(e["fabricante"]),
             lit(e["ubicacion"]), lit(e["lugar"]), lit(e["estado"]), lit(e["condicion"]), lit(e["numero_serie"]),
             num_sql(e["metros_n"]), lit(e["fecha_prox_mant"]), lit(e["notas"])]
            for e in d["eq"]],
           ") as v(codigo, codigo_anterior, articulo, fabricante, ubicacion, lugar,\n"
           "       estado, condicion, numero_serie, metros, fecha_prox, notas)\n"
           "join public.inv_catalogo c on c.empresa = 'cleansea' and c.nombre = v.articulo\n"
           "join public.inv_ubicaciones u on u.empresa = 'cleansea' and u.codigo = v.ubicacion\n"
           "left join public.inv_lugares l on l.ubicacion_id = u.id and l.nombre = v.lugar;")

    bloque(f"7. Stock ({len(d['st'])})",
           "insert into public.inv_stock (articulo_id, ubicacion_id, lugar_id, cantidad, notas, codigos_anteriores)\n"
           "select c.id, u.id, l.id, v.cantidad::numeric, v.notas, v.codigos::text[]",
           [[lit(s["articulo"]), lit(s["ubicacion"]), lit(s["lugar"]), num_sql(s["cantidad_n"]), lit(s["notas"]),
             lit("{" + ",".join(s["codigos"]) + "}")]
            for s in d["st"]],
           ") as v(articulo, ubicacion, lugar, cantidad, notas, codigos)\n"
           "join public.inv_catalogo c on c.empresa = 'cleansea' and c.nombre = v.articulo\n"
           "join public.inv_ubicaciones u on u.empresa = 'cleansea' and u.codigo = v.ubicacion\n"
           "left join public.inv_lugares l on l.ubicacion_id = u.id and l.nombre = v.lugar;")

    w(f"-- 8. Contadores ({len(d['contadores'])}; 0 para las familias sin equipos)")
    w("insert into public.inv_contadores (prefijo, ultimo_numero) values")
    w(",\n".join(f"  ({lit(p)}, {n})" for p, n in sorted(d["contadores"].items())) + ";")
    w("")

    w("-- 9. Controles finales: si algo no cierra, se deshace toda la carga.")
    w("do $$")
    w("declare")
    w("  n bigint;")
    w("begin")
    for tabla, n in esperado.items():
        w(f"  select count(*) into n from public.{tabla};")
        w(f"  if n <> {n} then raise exception '{tabla}: se esperaban {n} filas y hay %', n; end if;")
    checks = [
        ("public.inv_catalogo where subtipo_id is not null", con_subtipo, "artículos con subtipo"),
        ("public.inv_equipos where lugar_id is not null", eq_con_lugar, "equipos con lugar"),
        ("public.inv_stock where lugar_id is not null", st_con_lugar, "líneas de stock con lugar"),
    ]
    for desde, n, que in checks:
        w(f"  select count(*) into n from {desde};")
        w(f"  if n <> {n} then raise exception '{que}: se esperaban {n} y hay %', n; end if;")
    w("  if exists (")
    w("    select 1 from public.inv_equipos e")
    w("    where not exists (")
    w("      select 1 from public.inv_contadores c")
    w("      where c.prefijo = substr(e.codigo, 4, 3) and c.ultimo_numero >= substr(e.codigo, 8, 4)::int)")
    w("  ) then")
    w("    raise exception 'Hay equipos con un código mayor que el contador de su prefijo.';")
    w("  end if;")
    w("end $$;")
    w("")
    w("commit;")
    w("")
    w("-- Resumen")
    w("select 'inv_lugares' as tabla, count(*) as filas from public.inv_lugares")
    for tabla in list(esperado)[1:]:
        w(f"union all select '{tabla}', count(*) from public.{tabla}")
    w(";")
    return "\n".join(L) + "\n", esperado


def main():
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(2)
    carpeta = Path(sys.argv[1]).resolve()
    salida = Path(sys.argv[2]).resolve()
    if dentro_del_repo(carpeta) or dentro_del_repo(salida):
        print(f"ERROR: los datos reales no pueden estar dentro del repo ({REPO}).")
        sys.exit(1)

    datos = validar_y_preparar(carpeta)
    if errores:
        print(f"No se generó nada: {len(errores)} problema(s).")
        for e in errores:
            print("  -", e)
        sys.exit(1)

    sql, esperado = generar_sql(datos, carpeta.name)
    salida.parent.mkdir(parents=True, exist_ok=True)
    salida.write_text(sql, encoding="utf-8", newline="\n")
    print(f"Generado {salida} ({salida.stat().st_size / 1024:.0f} KB)")
    for tabla, n in esperado.items():
        print(f"  {tabla:15} {n}")
    if datos["alias_desc"]:
        print(f"  (alias descartados por repetidos del mismo artículo: {datos['alias_desc']})")


if __name__ == "__main__":
    main()
