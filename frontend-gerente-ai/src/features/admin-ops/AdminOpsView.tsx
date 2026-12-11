import { SystemHealthChart } from "./components/SystemHealthChart";
import { OpsMetrics } from "./components/OpsMetrics";
import { LatenciaPanel } from "./components/LatenciaPanel";
import { useLatencia } from "./hooks/useLatencia";

export function AdminOpsView() {
  /*
    Una sola consulta para toda la pagina. La comparten el tablero completo y
    la tarjeta de "Tiempo de respuesta" de arriba, que antes mostraba una
    cifra escrita a mano.
  */
  const latencia = useLatencia();

  return (
    <div className="flex flex-col h-full">
      <h2 className="text-xl font-bold text-foreground mb-6">Sistema (Ops)</h2>
      <OpsMetrics latencia={latencia.datos} />

      {/*
        La linea base de SCRUM-48: el unico bloque de esta pagina que lee datos
        reales del backend. Va primero porque es el que sirve para decidir algo.
      */}
      <div className="mb-8">
        <LatenciaPanel {...latencia} />
      </div>

      <SystemHealthChart />
    </div>
  );
}
