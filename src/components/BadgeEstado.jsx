const CLASES = {
  "Disponible": "badge-verde",
  "En uso": "badge-azul",
  "En reparación": "badge-amarillo",
  "Fuera de servicio": "badge-rojo",
};

export default function BadgeEstado({ estado }) {
  return <span className={`badge ${CLASES[estado] ?? ""}`}>{estado}</span>;
}
