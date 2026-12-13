# Línea base de latencia (WhatsApp)

## Para qué existe

Para poder decir **dónde** se va el tiempo de un mensaje, con números. Antes
solo había un total en una línea de log, y un total no se puede arreglar: no
dice qué arreglar.

Es también el prerrequisito de cualquier optimización posterior. Sin una foto
del "antes", nadie puede demostrar que mejoró algo.

## El endpoint

```
GET /ai/metricas/latencia
Authorization: Bearer <sesión de un usuario MASTER>
```

Solo lectura, y **solo para MASTER**: es información de operación de todo el
producto, no de un negocio. Sin sesión responde 401; con una sesión normal,
403. Mismo criterio que `POST /retencion-mensajes/ejecutar`.

No va con la API key del canal aunque mida WhatsApp, y la razón importa: esa
llave es del workflow, y repartirla para que alguien mire un tablero sería
repartir la credencial que da entrada a `/ai/interpret`.

Devuelve agregados —percentiles y cuántas muestras los respaldan—, nunca
teléfonos, nombres ni textos de mensajes. Hay una prueba que lo verifica.

La pantalla para verlo va en el panel de administración del frontend, que ya
tiene sesión MASTER y ya manda la cabecera. Mientras tanto se consulta así:

```bash
curl -s https://<api>/ai/metricas/latencia \
  -H "Authorization: Bearer $TOKEN_MASTER" | jq
```

```jsonc
{
  "desde": "2026-11-05T03:10:22.481Z",   // la muestra más vieja que queda
  "hasta": "2026-11-05T04:02:19.903Z",
  "ventana": { "maximoMuestras": 1000 },
  "mensajes": 412,                        // aportaron muestras
  "mensajesCompletos": 388,               // los que respaldan "total"
  "clasificacion": {                      // desde que arrancó el proceso
    "atendido": 388, "degradado": 4, "error": 0, "sin_negocio": 20,
    "limitado": 2, "duplicado": 11
  },
  "total": { "muestras": 388, "p50": 2140, "p95": 4870, "p99": 9120, "max": 14300 },
  "grupos": {
    "recepcion": { "muestras": 388, "p50": 1, "p95": 3, "p99": 8, "max": 22 },
    "nlu":       { "muestras": 388, "p50": 1680, "p95": 4100, "p99": 8300, "max": 13200 },
    "bd":        { "muestras": 388, "p50": 420, "p95": 980, "p99": 1600, "max": 3100 }
  },
  "etapas": [
    { "etapa": "recepcion", "grupo": "recepcion", "externa": false, "muestras": 412, "p50": 1, "p95": 3, "p99": 8, "max": 22 },
    { "etapa": "enrutamiento", "grupo": "bd", "externa": false, "muestras": 412, "p50": 90, "p95": 210, "p99": 400, "max": 900 }
    // ...
  ]
}
```

## El recorrido de un mensaje

| Etapa | Grupo | Qué es |
| --- | --- | --- |
| `transporte` | recepcion | Meta → workflow → esta API. **Externa**: ver abajo. |
| `recepcion` | recepcion | Validación del DTO, deduplicación y límite por remitente. Sin I/O. |
| `enrutamiento` | bd | Resolver el remitente a una sede. |
| `cuota` | bd | Reservar el mensaje contra la cuota del plan (una transacción con un candado por negocio). |
| `historial` | bd | Leer los turnos anteriores y el mensaje citado. |
| `nlu` | nlu | Todo lo que se espera al modelo: reintentos, proveedor de respaldo y corrección de JSON incluidos. |
| `persistencia` | bd | Lo que el cerebro financiero hace con la intención. |
| `bitacora` | bd | Guardar el par pregunta/respuesta. |
| `envio` | envio | Respuesta devuelta → el workflow confirma el envío. **Externa**. |

Se mide fino y se reporta agrupado. "Base de datos: 900 ms" no deja arreglar
nada; `cuota: 700 ms` sí.

## Cómo leer estos números sin equivocarse

**Percentiles, no promedios.** Con 95 mensajes en 2 s y 5 en 40 s, el promedio
dice "3,9 s" y suena bien, cuando en realidad hay cinco personas convencidas de
que el bot no funciona. El p95 las muestra.

**Los percentiles no se suman.** El `p95` del grupo `bd` no es la suma de los
`p95` de sus etapas: es el p95 de lo que cada mensaje gastó en total en base de
datos. Sumar percentiles da un número que no le pasó a ningún mensaje real.

**`total` y `grupos` solo miran los mensajes completos**, y "completo" son dos
cosas a la vez: que se **atendiera** y que pasara por el **modelo**. Un número
desconocido se responde en 40 ms, un mensaje degradado pasó por el modelo pero
el usuario no recibió lo que pidió, y uno cortado por plan se atendió sin
llamar al modelo: ninguno representa la latencia de un mensaje que funcionó.
Todos ellos sí aportan a sus etapas —ahí es donde se ve el problema— y
`clasificacion` dice cuántos hubo de cada tipo.

**Cuando falla el modelo, su tiempo va a `nlu`.** El proveedor no llega a
reportar su latencia, así que si no se atribuyera a mano, los segundos de los
reintentos aparecerían como tiempo de base de datos. Lo encontró una prueba
manual: un 503 de Gemini dejaba 8,4 s en `persistencia`. Un tablero que señala
al culpable equivocado es peor que no tener tablero.

**`nlu` no es `meta.latencyMs`.** Ese campo lo reporta el proveedor y es solo el
último intento, el que respondió. `nlu` es la espera completa: si el modelo
falla y contesta a la segunda, las dos llamadas y la pausa son del modelo, no
de la base de datos.

**`error` es que nadie respondió.** El backend lanzó y el workflow recibió un
5xx. Se anota la etapa donde se cortó (`enrutamiento`, `cuota`…), que es la
pista para buscar la causa. Como los degradados, no cuenta en el `total`.

**Duplicados y limitados no entran en la ventana.** Los dos contestan en
microsegundos: contarlos bajaría los percentiles sin que el sistema haya
mejorado en nada. Se cuentan en `clasificacion` y nada más.

**`externa: true` = dos relojes distintos.** `transporte` y `envio` comparan el
reloj de otra máquina (o de otra petición) con el nuestro, así que arrastran el
desfase entre ambos. Con NTP a los dos lados el desfase es de milisegundos y
los tramos son de cientos, así que orientan bien; por eso mismo quedan **fuera
del `total`**, para que ese número siga siendo exacto. Las marcas imposibles
—negativas o de más de 5 minutos— se descartan en vez de envenenar el p99.

**Una etapa ausente no es un cero.** Si una etapa no aparece, ese mensaje no la
recorrió. Anotarle 0 ms bajaría su percentil con trabajo que nunca se hizo.

## La etapa `transporte` depende del workflow

Es el único dato que el backend no puede averiguar solo: el primer tramo ocurre
antes de que exista la petición. Para medirlo, el workflow manda en
`POST /ai/interpret` un campo más:

```jsonc
{ "recibidoEn": "2026-11-05T03:10:22.481Z" }  // ISO-8601, cuándo le llegó el webhook
```

La hora se toma en el nodo **Extraer datos**, justo al recibir el webhook, y no
en el nodo que llama al backend. `$now` vale lo que vale cuando se ejecuta el
nodo: puesto en la petición HTTP mediría casi cero y dejaría fuera la descarga
de las notas de voz, que es lo que más tarda de este tramo.

Es **opcional y sin efecto**: mientras no llegue, todo funciona igual y la
etapa simplemente no aparece en el tablero. No cambia la respuesta ni el
procesamiento, y una marca mal formada se ignora.

## Alcance y límites

- **Memoria del proceso**, igual que el dedupe y el límite por remitente. Se
  reinicia con cada despliegue; `desde` dice qué periodo cubre la ventana.
- **Ventana de las últimas 1.000 muestras** por serie (~8 KB cada una). El p99
  se apoya en 10 muestras, que es lo mínimo para que signifique algo.
- **Costo en el camino crítico:** unos `Date.now()`. No agrega ni una consulta
  ni una escritura, y no cambia ninguna decisión del flujo.
- **Medir nunca tumba un mensaje.** Si el registro falla, queda un `WARN` en el
  log y la respuesta sale igual. Misma regla que `saveMessage`.
- Se usa `performance.now()` y no `Date.now()`: el NTP puede mover la hora de
  la pared en mitad de una medición, y una sola muestra absurda arruina el p99
  de toda la ventana.

## El rastro durable: la línea de log

Los percentiles en memoria se van con el despliegue, pero cada mensaje deja una
línea en el log de la plataforma:

```
LATENCIA {"resultado":"atendido","totalMs":2140,"recepcion":1,"enrutamiento":90,"cuota":120,"historial":210,"persistencia":59,"nlu":1660,"bitacora":0}
```

Lleva milisegundos y nada más: ni teléfonos, ni nombres de clientes, ni el
texto del mensaje (mismo criterio que `DEBUG_MESSAGE_CONTENT`). Para reconstruir
una línea base de un periodo ya pasado, se filtran estas líneas del historial
de Railway por el prefijo `LATENCIA`.

## Lo que falta para un histórico consultable

Un tablero con evolución en el tiempo necesita persistir las muestras, y eso
necesita una tabla nueva. Hoy no existe: `ConsumoIa.latenciaMs` guarda solo la
latencia del modelo, no el desglose. Queda como trabajo aparte, y pasa por
quien administra el esquema.
