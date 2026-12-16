import { IsOptional, IsString, Length } from 'class-validator';

/**
 * Lo que n8n reporta despues de intentar enviar un recordatorio.
 *
 * El motor no marca nada como enviado al entregarlo: lo marca cuando n8n
 * confirma. Esa diferencia es la que permite reintentar, porque un envio que
 * falla sigue pendiente en vez de desaparecer como si hubiera salido.
 */
export class RecordatorioEnviadoDto {
  /** El `id` del recordatorio que devolvio `GET /ai/recordatorios/pendientes`. */
  @IsString()
  @Length(1, 100)
  id!: string;

  /** El id con el que Meta acepto el envio, si lo hubo. */
  @IsOptional()
  @IsString()
  @Length(1, 200)
  wamid?: string;
}

export class RecordatorioFallidoDto {
  @IsString()
  @Length(1, 100)
  id!: string;

  /**
   * Por que fallo. Se guarda recortado y sirve para diagnosticar sin entrar a
   * los logs de n8n, que es donde nadie mira hasta que ya es tarde.
   */
  @IsString()
  @Length(1, 500)
  motivo!: string;
}
