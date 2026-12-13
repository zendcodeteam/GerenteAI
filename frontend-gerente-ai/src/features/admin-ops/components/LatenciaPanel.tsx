import { AlertTriangle, Gauge, Info, Lock, RefreshCw } from 'lucide-react';

import {
  COLOR_DE_GRUPO,
  DETALLE_DE_ETAPA,
  NOMBRE_DE_ETAPA,
  NOMBRE_DE_GRUPO,
  NOMBRE_DE_RESULTADO,
  ORDEN_DE_ETAPAS,
  ms,
  type EtapaMedida,
  type Grupo,
  type Percentiles,
  type Resultado,
} from '../api/latenciaApi';
import { REFRESCO_MS, type EstadoLatencia } from '../hooks/useLatencia';

// Sin `envio`: compara dos relojes y queda fuera del total. Sumarlo aquí haría
// que los porcentajes no fueran los del tiempo que muestran las cifras.
const GRUPOS_DEL_TOTAL: readonly Grupo[] = ['recepcion', 'nlu', 'bd'];

const RESULTADOS: readonly Resultado[] = [
  'atendido',
  'degradado',
  'error',
  'sin_negocio',
  'limitado',
  'duplicado',
];

function horaCorta(iso: string | null): string {
  if (!iso) return '—';
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) return '—';
  return fecha.toLocaleTimeString('es-CO', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * Un número grande con su etiqueta.
 *
 * `destacado` es solo para el p50: es la cifra que responde "cuánto tarda
 * normalmente", y el resto del tablero existe para matizarla.
 */
function Cifra({
  etiqueta,
  valor,
  ayuda,
  destacado = false,
}: {
  etiqueta: string;
  valor: string;
  ayuda: string;
  destacado?: boolean;
}) {
  return (
    <div className="rounded-xl border border-border bg-background/60 p-4">
      <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
        {etiqueta}
      </p>
      <p
        className={`mt-1 font-black tracking-tight tabular-nums ${
          destacado ? 'text-3xl text-foreground' : 'text-2xl text-foreground/80'
        }`}
      >
        {valor}
      </p>
      <p className="mt-1 text-[11px] leading-snug text-muted-foreground">{ayuda}</p>
    </div>
  );
}

/**
 * La barra de una etapa.
 *
 * El relleno sólido es el p50 y la extensión translúcida llega hasta el p95:
 * así se ve de un golpe cuánto tarda normalmente y cuánto se dispara en los
 * días malos. La escala es común a todas las etapas —el p95 más alto manda—
 * porque el objetivo es comparar entre ellas, no admirar cada barra sola.
 */
function BarraEtapa({ etapa, escala }: { etapa: EtapaMedida; escala: number }) {
  const color = COLOR_DE_GRUPO[etapa.grupo];
  const anchoP50 = escala > 0 ? Math.max((etapa.p50 / escala) * 100, 0.6) : 0;
  const anchoP95 = escala > 0 ? Math.max((etapa.p95 / escala) * 100, anchoP50) : 0;

  return (
    <div className="group py-2.5">
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden
            className="h-2.5 w-2.5 shrink-0 rounded-sm"
            style={{ backgroundColor: color }}
          />
          <span className="truncate text-sm font-bold text-foreground">
            {NOMBRE_DE_ETAPA[etapa.etapa]}
          </span>
          {etapa.externa && (
            <span
              title="Compara relojes de dos máquinas distintas, así que es orientativa y queda fuera del total."
              className="shrink-0 rounded-full border border-border px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-muted-foreground"
            >
              Externa
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-baseline gap-3 tabular-nums">
          <span className="text-sm font-black text-foreground">{ms(etapa.p50)}</span>
          <span className="text-xs font-medium text-muted-foreground">
            p95 {ms(etapa.p95)}
          </span>
        </div>
      </div>

      <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-muted/60">
        <div
          className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-500"
          style={{ width: `${anchoP95}%`, backgroundColor: color, opacity: 0.28 }}
        />
        <div
          className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-500"
          style={{ width: `${anchoP50}%`, backgroundColor: color }}
        />
      </div>

      <p className="mt-1 hidden text-[11px] leading-snug text-muted-foreground group-hover:block">
        {DETALLE_DE_ETAPA[etapa.etapa]} · p99 {ms(etapa.p99)} · máx {ms(etapa.max)} ·{' '}
        {etapa.muestras} muestras
      </p>
    </div>
  );
}

/** Dónde se va el tiempo: una sola barra partida en los grupos del total. */
function ComposicionPorGrupo({
  grupos,
}: {
  grupos: Partial<Record<Grupo, Percentiles>>;
}) {
  const presentes = GRUPOS_DEL_TOTAL.filter((g) => grupos[g] !== undefined);
  const suma = presentes.reduce((acc, g) => acc + (grupos[g]?.p50 ?? 0), 0);

  if (suma <= 0) return null;

  return (
    <div>
      <div className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full">
        {presentes.map((g) => (
          <div
            key={g}
            className="h-full first:rounded-l-full last:rounded-r-full"
            style={{
              width: `${((grupos[g]?.p50 ?? 0) / suma) * 100}%`,
              backgroundColor: COLOR_DE_GRUPO[g],
            }}
            title={`${NOMBRE_DE_GRUPO[g]}: ${ms(grupos[g]?.p50 ?? 0)}`}
          />
        ))}
      </div>

      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
        {presentes.map((g) => (
          <div key={g} className="flex items-center gap-2">
            <span
              aria-hidden
              className="h-2.5 w-2.5 rounded-sm"
              style={{ backgroundColor: COLOR_DE_GRUPO[g] }}
            />
            <span className="text-xs font-bold text-foreground">
              {NOMBRE_DE_GRUPO[g]}
            </span>
            <span className="text-xs tabular-nums text-muted-foreground">
              {ms(grupos[g]?.p50 ?? 0)} ·{' '}
              {Math.round(((grupos[g]?.p50 ?? 0) / suma) * 100)}%
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Línea base de latencia del canal de WhatsApp.
 *
 * Es el entregable de SCRUM-48 y lo lee una persona del equipo, no un cliente:
 * la ruta ya está detrás de `MasterRoute`, y el backend vuelve a comprobarlo y
 * responde 403 a cualquier otro rol.
 */
export function LatenciaPanel({
  datos,
  error,
  cargando,
  refrescando,
  recargar,
}: EstadoLatencia) {
  // ----------------------------------------------------------------- estados

  if (cargando) {
    return (
      <section className="rounded-2xl border border-border bg-card p-6 shadow-md">
        <div className="h-5 w-56 animate-pulse rounded bg-muted" />
        <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl bg-muted" />
          ))}
        </div>
      </section>
    );
  }

  // Un refresco fallido no borra lo que ya se estaba viendo: solo se avisa.
  if (error && !datos) {
    const esPermiso = /403|MASTER|permiso|Forbidden/i.test(error);

    return (
      <section className="rounded-2xl border border-border bg-card p-6 shadow-md">
        <div className="flex items-start gap-3">
          {esPermiso ? (
            <Lock className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
          ) : (
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-500" />
          )}
          <div>
            <p className="text-sm font-bold text-foreground">
              {esPermiso
                ? 'Esta sección es solo para la plataforma'
                : 'No se pudieron cargar las métricas'}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">{error}</p>
            {!esPermiso && (
              <button
                type="button"
                onClick={recargar}
                className="mt-3 inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-emerald-700"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reintentar
              </button>
            )}
          </div>
        </div>
      </section>
    );
  }

  if (!datos) return null;

  const etapas = [...datos.etapas].sort(
    (a, b) => ORDEN_DE_ETAPAS.indexOf(a.etapa) - ORDEN_DE_ETAPAS.indexOf(b.etapa),
  );

  const escala = etapas.reduce((max, e) => Math.max(max, e.p95), 0);
  const sinMuestras = datos.mensajes === 0;

  return (
    <section className="rounded-2xl border border-border bg-card p-6 shadow-md">
      {/* ---------------------------------------------------------- cabecera */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="rounded-full bg-sky-50 p-2.5 text-sky-500 dark:bg-sky-900/30">
            <Gauge className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-black tracking-tight text-foreground">
              Latencia del canal de WhatsApp
            </h3>
            <p className="text-xs font-medium text-muted-foreground">
              Dónde se va el tiempo de un mensaje, de punta a punta
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="text-right">
            <p className="text-xs font-bold tabular-nums text-foreground">
              {datos.mensajes} mensajes
            </p>
            <p className="text-[11px] tabular-nums text-muted-foreground">
              {horaCorta(datos.desde)} – {horaCorta(datos.hasta)}
            </p>
          </div>
          <button
            type="button"
            onClick={recargar}
            title="Actualizar ahora"
            className="rounded-lg border border-border p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <RefreshCw
              className={`h-4 w-4 ${refrescando ? 'animate-spin' : ''}`}
            />
          </button>
        </div>
      </div>

      {error && (
        <p
          role="status"
          className="mt-4 flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-foreground"
        >
          <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0 text-amber-500" />
          No se pudo actualizar. Estos son los últimos datos recibidos.
        </p>
      )}

      {sinMuestras ? (
        /*
         * Vacío no es un error: tras cada despliegue la ventana arranca de
         * cero, porque vive en la memoria del proceso. Decirlo evita que
         * alguien lo reporte como un fallo del tablero.
         */
        <div className="mt-6 rounded-xl border border-dashed border-border bg-background/60 p-8 text-center">
          <Info className="mx-auto h-6 w-6 text-muted-foreground" />
          <p className="mt-3 text-sm font-bold text-foreground">
            Todavía no hay muestras
          </p>
          <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
            La ventana vive en la memoria del proceso y se reinicia con cada
            despliegue. En cuanto entre el primer mensaje por WhatsApp, esto se
            llena solo.
          </p>
        </div>
      ) : (
        <>
          {/* ------------------------------------------------------- cifras */}
          {datos.total && (
            <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
              <Cifra
                etiqueta="Mediana (p50)"
                valor={ms(datos.total.p50)}
                ayuda="Lo que tarda un mensaje normal"
                destacado
              />
              <Cifra
                etiqueta="p95"
                valor={ms(datos.total.p95)}
                ayuda="1 de cada 20 tarda más que esto"
              />
              <Cifra
                etiqueta="p99"
                valor={ms(datos.total.p99)}
                ayuda="1 de cada 100 tarda más que esto"
              />
              <Cifra
                etiqueta="Máximo"
                valor={ms(datos.total.max)}
                ayuda="El peor caso de la ventana"
              />
            </div>
          )}

          <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
            El total cuenta solo los{' '}
            <strong className="font-bold text-foreground">
              {datos.mensajesCompletos}
            </strong>{' '}
            mensajes que recorrieron el camino entero hasta el modelo. Un número
            desconocido se responde en milisegundos, y mezclarlo dejaría una
            mediana que no le ocurre a nadie.
          </p>

          {/* ------------------------------------------------- composición */}
          <div className="mt-6 border-t border-border pt-5">
            <p className="mb-3 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
              Dónde se va el tiempo
            </p>
            <ComposicionPorGrupo grupos={datos.grupos} />
          </div>

          {/* ----------------------------------------------------- etapas */}
          <div className="mt-6 border-t border-border pt-5">
            <div className="mb-1 flex items-baseline justify-between">
              <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                Etapa por etapa
              </p>
              <p className="text-[10px] font-medium text-muted-foreground">
                barra sólida = p50 · extensión = p95
              </p>
            </div>
            <p className="mb-2 text-[11px] text-muted-foreground">
              En el orden en que ocurren, no de mayor a menor: la secuencia es
              la información.
            </p>
            <div className="divide-y divide-border/60">
              {etapas.map((etapa) => (
                <BarraEtapa key={etapa.etapa} etapa={etapa} escala={escala} />
              ))}
            </div>
          </div>

          {/* ---------------------------------------------- clasificación */}
          <div className="mt-6 border-t border-border pt-5">
            <p className="mb-3 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
              Cómo terminaron (desde el último despliegue)
            </p>
            <div className="flex flex-wrap gap-2">
              {RESULTADOS.map((r) => {
                const cuantos = datos.clasificacion[r] ?? 0;
                const esFallo =
                  (r === 'degradado' || r === 'error') && cuantos > 0;

                return (
                  <div
                    key={r}
                    className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 ${
                      esFallo
                        ? 'border-rose-500/40 bg-rose-500/10'
                        : 'border-border bg-background/60'
                    }`}
                  >
                    {esFallo && (
                      <AlertTriangle
                        aria-hidden
                        className="h-3.5 w-3.5 text-rose-500"
                      />
                    )}
                    <span className="text-xs font-bold text-foreground">
                      {NOMBRE_DE_RESULTADO[r]}
                    </span>
                    <span className="text-xs font-black tabular-nums text-foreground">
                      {cuantos}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <p className="mt-5 flex items-start gap-2 text-[11px] leading-relaxed text-muted-foreground">
            <Info aria-hidden className="mt-px h-3.5 w-3.5 shrink-0" />
            <span>
              Ventana de las últimas {datos.ventana.maximoMuestras} muestras,
              en memoria del proceso: se reinicia con cada despliegue. Se
              actualiza sola cada {REFRESCO_MS / 1000} s. Solo agregados —
              ningún teléfono, nombre ni texto de un mensaje sale de aquí.
            </span>
          </p>
        </>
      )}
    </section>
  );
}
