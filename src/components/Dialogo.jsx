import { useEffect, useRef } from "react";

// Cuadro modal. Con `fijo` (mientras se guarda) no se cierra con Escape: se frena la tecla misma,
// porque el navegador cierra el cuadro en el segundo Escape aunque el primero se haya frenado.
export default function Dialogo({ titulo, fijo, onCerrar, children }) {
  const ref = useRef(null);

  useEffect(() => {
    if (!ref.current.open) ref.current.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      className="dialogo"
      onKeyDown={(evento) => { if (fijo && evento.key === "Escape") evento.preventDefault(); }}
      onCancel={(evento) => { if (fijo) evento.preventDefault(); }}
      onClose={onCerrar}
    >
      <h2>{titulo}</h2>
      {children}
    </dialog>
  );
}
