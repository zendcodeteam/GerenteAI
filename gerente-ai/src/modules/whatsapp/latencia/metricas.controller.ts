import { Controller, ForbiddenException, Get, UseGuards } from '@nestjs/common';

import { CurrentUser } from '../../../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { LatenciaService, type ResumenLatencia } from './latencia.service';

type UsuarioAutenticado = { userId: string; rolGlobal: string };

/**
 * La linea base de latencia: p50, p95 y p99 por etapa del recorrido.
 *
 * Va en su propio controlador y NO en `WhatsappController`, aunque mida el
 * canal de WhatsApp. La razon es quien lo consume: aquel controlador existe
 * para el workflow y se protege con su API key, pero estas metricas no las
 * lee ningun programa, las lee una persona del equipo. Colgarlas de la llave
 * del workflow obligaria a repartir esa credencial para mirar un tablero.
 *
 * Por eso pide sesion de plataforma, igual que `RetencionMensajesController`:
 * es informacion de operacion de todo el producto, no de un negocio.
 *
 * Tampoco lleva `@SkipThrottle()`: aqui el limite global por IP si tiene
 * sentido, y un tablero que se refresca cada 10 s gasta 6 peticiones por
 * minuto de las 600 que hay.
 */
@Controller('ai/metricas')
@UseGuards(JwtAuthGuard)
export class MetricasLatenciaController {
  constructor(private readonly latencia: LatenciaService) {}

  /**
   * Solo lectura y solo agregados: percentiles y cuantas muestras los
   * respaldan. De aqui no sale ni un telefono, ni un nombre, ni el texto de un
   * mensaje, asi que mirar el tablero no expone datos de ningun negocio.
   */
  @Get('latencia')
  latenciaBase(@CurrentUser() usuario: UsuarioAutenticado): ResumenLatencia {
    if (usuario.rolGlobal !== 'MASTER') {
      throw new ForbiddenException(
        'Solo la plataforma (rol MASTER) puede consultar las métricas de latencia',
      );
    }

    return this.latencia.resumen();
  }
}
