import { Coins, Zap } from "lucide-react";

import { ms, type ResumenLatencia } from "../api/latenciaApi";

interface OpsMetricsProps {
  /**
   * La linea base real. Antes esta tarjeta decia "1.2s" escrito a mano, y al
   * quedar justo encima del tablero de latencia los dos numeros se
   * contradecian en la misma pantalla.
   *
   * Opcional: mientras carga, o si el backend no responde, la tarjeta muestra
   * un guion en vez de inventarse una cifra.
   */
  latencia?: ResumenLatencia | null;
}

export function OpsMetrics({ latencia }: OpsMetricsProps) {
  const p50 = latencia?.total?.p50 ?? null;
  const muestras = latencia?.mensajesCompletos ?? 0;
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
      {/* Gross Margin Card */}
      <div className="bg-card rounded-2xl p-6 shadow-md border border-border flex items-center justify-between">
        <div className="flex items-center gap-4">
          <div className="bg-indigo-50 dark:bg-indigo-900/30 p-3 rounded-full text-indigo-500">
            <Coins className="w-6 h-6" />
          </div>
          <div>
            <p className="text-sm font-bold text-foreground">Margen Bruto de IA</p>
            <p className="text-xs text-muted-foreground mb-1 font-medium">Rentabilidad vs costos de API</p>
            <div className="flex items-center gap-3">
              <p className="text-2xl font-black text-foreground tracking-tight">68%</p>
              <span className="text-[10px] bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400 px-2 py-0.5 rounded-full font-bold">Excelente</span>
            </div>
          </div>
        </div>
        <div className="text-right">
          <p className="text-xs text-emerald-600 font-bold">+2% este mes</p>
        </div>
      </div>

      {/* Response Time Card */}
      <div className="bg-card rounded-2xl p-6 shadow-md border border-border flex items-center justify-between">
        <div className="flex items-center gap-4">
          <div className="bg-rose-50 dark:bg-rose-900/30 p-3 rounded-full text-rose-500">
            <Zap className="w-6 h-6" />
          </div>
          <div>
            <p className="text-sm font-bold text-foreground">Tiempo de Respuesta</p>
            <p className="text-xs text-muted-foreground mb-1 font-medium">Recepción, procesamiento IA y respuesta</p>
            <p className="text-2xl font-black text-foreground tracking-tight tabular-nums">
              {p50 === null ? "—" : ms(p50)}
            </p>
          </div>
        </div>
        <div className="text-right">
          {/*
            Mediana y no promedio, y se dice cual es: el promedio esconde
            justo lo que importa. El detalle —p95, p99 y el desglose por
            etapa— esta en el tablero de abajo.
          */}
          <p className="text-xs font-bold text-muted-foreground">Mediana (p50)</p>
          <p className="text-[10px] text-muted-foreground mt-1 tabular-nums">
            {muestras > 0 ? `${muestras} mensajes completos` : "Sin muestras aún"}
          </p>
        </div>
      </div>
    </div>
  );
}
