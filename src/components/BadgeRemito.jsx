const CLASES = {
  "Emitido": "badge-azul",
  "Recibido": "badge-verde",
  "Recibido con diferencias": "badge-amarillo",
  "Rechazado": "badge-rojo",
};

// Estado de un remito; si está atrasado, avisa cuántos días lleva.
export default function BadgeRemito({ remito }) {
  return (
    <>
      <span className={`badge ${CLASES[remito.estado] ?? ""}`}>{remito.estado}</span>
      {remito.atrasado && <> <span className="badge badge-rojo">Hace {remito.dias} días</span></>}
    </>
  );
}
