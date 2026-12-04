# Red móvil por antenas y barrios — etapa 4

## Qué simula el servidor

La capa provincial de observaciones de velocidad y latencia continúa siendo la referencia de rendimiento externo. Sobre ella se agrega una red móvil local configurable por antenas:

- Cada antena tiene capacidad de tráfico (Mbps), capacidad máxima de abonados, consumo eléctrico, batería de respaldo, potencia de recarga y estado administrativo.
- Cada antena puede cubrir uno o varios barrios; la relación guarda porcentaje de señal, usuarios de fondo y tráfico de fondo estimado.
- Varias antenas pueden cubrir un mismo barrio. La cobertura combinada se calcula sin sumar porcentajes por encima del 100%.
- La capacidad y el tráfico de fondo determinan congestión y velocidad efectiva. La cantidad de abonados determina cuándo la celda se satura.
- El resultado local modifica la velocidad, latencia, calidad y disponibilidad que recibe el ciudadano.

La señal es un parámetro de cobertura administrado, no una predicción geográfica. Todavía no hay cálculo por coordenadas, relieve, edificios, frecuencia, interferencias ni traspaso automático entre antenas.

## Energía y continuidad del servicio

- Cada antena consume kW mientras opera sin electricidad de red y dispone de una reserva en kWh.
- Si hay electricidad, opera desde la red y recarga la batería hasta su capacidad, limitada por su potencia de carga.
- Si hay apagón, la batería se consume según el consumo configurado. Al agotarse, la antena deja de dar servicio a los barrios que dependían de ella.
- El estado y la energía restante quedan persistidos en SQLite.
- Un ciclo autónomo del servidor liquida la energía cada 30 segundos, incluso cuando no hay jugadores conectados.
- Un corte administrativo de la red móvil de toda la localidad sigue teniendo prioridad sobre la cobertura de las antenas. La batería de una antena no revoca una avería general del servicio.

La potencia de consumo de la antena se utiliza para calcular su respaldo y autonomía. Todavía no se suma automáticamente a la demanda en kW del circuito eléctrico; la carga del equipo debe configurarse también en la demanda del circuito hasta completar esa integración.

## Integración con los servicios del jugador

Cuando una localidad tiene antenas configuradas, la cobertura del barrio de residencia afecta:
- Mensajes directos: el mensaje queda en cola sin cobertura y se reanuda al recuperar señal.
- SMS: envío, entrega y lectura requieren cobertura local; congestión y calidad modifican su demora.
- Llamadas: ambos participantes necesitan cobertura para iniciar, aceptar y mantener la llamada.
- Descarga de aplicaciones: velocidad y demora utilizan las condiciones locales.
- Drak Market: exige cobertura móvil.
- El estado aparece en los servicios de la vivienda y en `GET /api/world/telecom`.

Las aplicaciones conservan el comportamiento anterior en localidades donde todavía no hay antenas configuradas. Una vez que se configura la primera antena de una localidad, los barrios sin una relación de cobertura dejan de tener servicio simulado hasta que se les asigne al menos una celda.

## API administrativa

Todas las rutas requieren `WORLD_ADMIN_TOKEN` y la cabecera `x-world-admin-token`.

| Ruta | Uso |
|---|---|
| `POST /api/admin/mobile-network/site` | Crear o actualizar una antena, sus Mbps, abonados, consumo, batería y recarga. |
| `POST /api/admin/mobile-network/coverage` | Vincular antena y barrio con señal, usuarios y tráfico de fondo. |
| `GET /api/admin/mobile-network/sites?provinceId=...&localityId=...` | Consultar antenas, estado eléctrico, batería y barrios cubiertos. |

Ejemplo de alta:
```json
{
  "provinceId": "la-habana",
  "localityId": "centro-habana",
  "siteName": "Antena Centro Habana 01",
  "capacityMbps": 80,
  "subscriberCapacity": 1200,
  "powerConsumptionKw": 2.5,
  "batteryCapacityKwh": 12,
  "initialBatteryKwh": 12,
  "batteryChargeKw": 2
}
```

Ejemplo de cobertura:
```json
{
  "provinceId": "la-habana",
  "localityId": "centro-habana",
  "siteId": "ID_DEVUELTO_POR_EL_ALTA",
  "neighborhood": "Centro Habana",
  "signalPercent": 85,
  "backgroundUsers": 350,
  "backgroundTrafficMbps": 18
}
```

Los valores de estos ejemplos son parámetros de prueba del juego, no datos reales de ETECSA ni de una antena cubana.

## Archivos

- `src/mobile-network-simulation.ts`: respaldo eléctrico, cobertura, capacidad y congestión.
- `tests/mobile-network-simulation.test.ts`: pruebas unitarias del motor puro.
- `src/database.ts`: persistencia de antenas y cobertura por barrio.
- `src/server.ts`: liquidación autónoma, API administrativa e integración con servicios de teléfono.

## Pendiente y validación

- Añadir averías específicas por antena, reparación de telecomunicaciones y repuestos.
- Descontar el consumo normal de cada antena de la demanda del circuito eléctrico, no solo utilizar el estado de disponibilidad de la red.
- Modelar capacidad de transporte/backhaul, cobertura por coordenadas, interferencias y conmutación entre celdas.
- Crear panel visual de administración de antenas.
- Ejecutar pruebas de servidor, migraciones SQLite y typecheck.

No se han ejecutado `npm test`, `npm run typecheck`, `npm run build` ni GitHub Actions durante esta integración. Las pruebas unitarias están escritas, no verificadas en el runtime del servidor.
