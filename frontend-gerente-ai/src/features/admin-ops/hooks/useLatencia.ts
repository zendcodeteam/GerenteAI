import { useCallback, useEffect, useState } from 'react';

import { latenciaApi, type ResumenLatencia } from '../api/latenciaApi';

/** Cada cuánto se repinta solo. 10 s gasta 6 de las 600 peticiones/minuto. */
export const REFRESCO_MS = 10_000;

export interface EstadoLatencia {
  datos: ResumenLatencia | null;
  error: string | null;
  cargando: boolean;
  refrescando: boolean;
  recargar: () => void;
}

/**
 * La línea base de latencia, consultada una sola vez para toda la página.
 *
 * Vive aquí y no dentro del panel porque hay dos sitios que la pintan: el
 * tablero completo y la tarjeta de "Tiempo de respuesta" de arriba. Si cada
 * uno la pidiera por su cuenta serían dos peticiones cada diez segundos, y
 * —peor— los dos podrían enseñar números distintos durante unos instantes.
 */
export function useLatencia(): EstadoLatencia {
  const [datos, setDatos] = useState<ResumenLatencia | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);
  const [refrescando, setRefrescando] = useState(false);

  const cargar = useCallback(async (silencioso = false) => {
    if (silencioso) setRefrescando(true);

    try {
      const resumen = await latenciaApi.resumen();
      setDatos(resumen);
      setError(null);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'No se pudieron cargar las métricas de latencia.',
      );
    } finally {
      setCargando(false);
      setRefrescando(false);
    }
  }, []);

  useEffect(() => {
    void cargar();
    const id = window.setInterval(() => void cargar(true), REFRESCO_MS);
    return () => window.clearInterval(id);
  }, [cargar]);

  return {
    datos,
    error,
    cargando,
    refrescando,
    recargar: () => void cargar(true),
  };
}
