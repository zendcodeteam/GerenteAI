import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { ModalidadDeudaProveedor, EstadoDeudaProveedor } from '@prisma/client';

export class UpdateDeudaProveedorDto {
  @IsString()
  @IsOptional()
  proveedorId?: string;

  @IsString()
  @IsOptional()
  suministro?: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @IsOptional()
  @Type(() => Number)
  montoTotal?: number;

  @IsDateString(
    { strict: true },
    { message: 'La fecha límite debe ser una fecha válida (AAAA-MM-DD)' },
  )
  @IsOptional()
  fechaLimite?: string;

  @IsEnum(ModalidadDeudaProveedor)
  @IsOptional()
  modalidad?: ModalidadDeudaProveedor;

  @ValidateIf(
    (o: UpdateDeudaProveedorDto) =>
      o.modalidad === ModalidadDeudaProveedor.CUOTAS,
  )
  @IsInt()
  @Min(2, { message: 'El número de cuotas debe ser mayor o igual a 2' })
  @IsOptional()
  @Type(() => Number)
  numeroCuotas?: number;

  @IsBoolean()
  @IsOptional()
  aplicaInteres?: boolean;

  @ValidateIf((o: UpdateDeudaProveedorDto) => o.aplicaInteres === true)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100, { message: 'El porcentaje de interés no puede ser mayor a 100' })
  @IsOptional()
  @Type(() => Number)
  porcentajeInteres?: number;

  @IsEnum(EstadoDeudaProveedor)
  @IsOptional()
  estado?: EstadoDeudaProveedor;
}
