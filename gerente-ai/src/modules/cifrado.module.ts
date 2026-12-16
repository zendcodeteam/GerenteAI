import { Global, Module } from '@nestjs/common';

import { CifradoService } from '../services/cifrado.service';

/**
 * El cifrado de datos sensibles, disponible en todo el backend.
 *
 * Global como `PrismaModule`: lo necesitan sitios que no se conocen entre si
 * —el servicio de nomina del panel y el adaptador que guarda lo que llega por
 * WhatsApp— y encadenar imports solo para esto no aporta nada.
 */
@Global()
@Module({
  providers: [CifradoService],
  exports: [CifradoService],
})
export class CifradoModule {}
