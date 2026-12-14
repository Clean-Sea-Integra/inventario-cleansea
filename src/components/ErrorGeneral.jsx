import { Component } from "react";

// Si algo falla al dibujar una pantalla, en vez de dejarla en blanco se avisa y se ofrece recargar.
export default class ErrorGeneral extends Component {
  state = { fallo: false };

  static getDerivedStateFromError() {
    return { fallo: true };
  }

  componentDidCatch(error) {
    console.error(error);
  }

  render() {
    if (!this.state.fallo) return this.props.children;
    return (
      <main className="aviso">
        <h1>Algo falló</h1>
        <p>La pantalla no se pudo mostrar. Recargá la página; si sigue igual, avisale al administrador.</p>
        <button className="btn" onClick={() => window.location.reload()}>Recargar</button>
      </main>
    );
  }
}
