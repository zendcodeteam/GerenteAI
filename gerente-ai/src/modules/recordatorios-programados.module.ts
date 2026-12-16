import { Module } from '@nestjs/common';

import { RecordatoriosProgramadosService } from '../services/recordatorios-programados.service';

/**
 * El motor de recordatorios, suelto de quien lo use.
 *
 * Se publica como modulo propio porque lo van a importar dos sitios que no se
 * conocen entre si —los avisos de fiados, en el canal de WhatsApp, y los de
 * cuentas por pagar— y ninguno de los dos deberia depender del otro para tener
 * recordatorios.
 *
 * `PrismaService` no se importa: `PrismaModule` es @Global.
 */
@Module({
  providers: [RecordatoriosProgramadosService],
  exports: [RecordatoriosProgramadosService],
})
export class RecordatoriosProgramadosModule {}
