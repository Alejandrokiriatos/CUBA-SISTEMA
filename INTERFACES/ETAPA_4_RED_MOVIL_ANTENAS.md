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

- Cada antena tiene una demanda de potencia en kW que se suma automáticamente al circuito local en los modos gestionado y rotativo; dispone además de una batería de respaldo en kWh.
- Si hay electricidad, opera desde la red y recarga la batería hasta su capacidad, limitada por su potencia de carga.
- Si hay apagón, la batería se consume según el consumo configurado. Al agotarse, la antena deja de dar servicio a los barrios que dependían de ella.
- El estado y la energía restante quedan persistidos en SQLite.
- Un ciclo autónomo del servidor liquida la energía cada 30 segundos, incluso cuando no hay jugadores conectados.
- Un corte administrativo de la red móvil de toda la localidad sigue teniendo prioridad sobre la cobertura de las antenas. La batería de una antena no revoca una avería general del servicio.

En los modos de despacho gestionado y rotativo, el consumo de las antenas activas se añade a la demanda del circuito. En el modo manual, la disponibilidad sigue siendo controlada por administración y no se calcula reparto automático de carga.

## Integración con los servicios del jugador

Cuando una localidad tiene antenas configuradas, la cobertura del barrio de residencia afecta:
- Mensajes directos: el mensaje queda en cola sin cobertura y se reanuda al recuperar señal.
- SMS: envío, entrega y lectura requieren cobertura local; congestión y calidad modifican su demora.
- Llamadas: ambos participantes necesitan cobertura para iniciar, aceptar y mantener la llamada.
- Descarga de aplicaciones: velocidad y demora utilizan las condiciones locales.
- Drak Market: exige cobertura móvil.
- El estado aparece en los servicios de la vivienda y en `GET /api/world/telecom`.

También se exige cobertura local para operaciones bancarias (cajeros y transferencias), compras en mercados y ventas de negocios cuando dependen de la red. Las respuestas de vivienda, servicios, telecomunicaciones, eventos, mercado, negocios y cajero muestran la disponibilidad efectiva del barrio, no solamente el interruptor general de la localidad.

Las aplicaciones conservan el comportamiento anterior en localidades donde todavía no hay antenas configuradas. Una vez que se configura la primera antena de una localidad, los barrios sin una relación de cobertura dejan de tener servicio simulado hasta que se les asigne al menos una celda.



Las averías de antena quedan registradas en `locality_mobile_network_site_incidents`. Se crea una orden para `tecnico-telecom`, con prioridad por severidad y consumo de combustible/repuestos desde el almacén de telecomunicaciones. El técnico puede iniciar su turno en la localidad donde esté esa orden; al completar el trabajo el servidor reactiva la antena y reintenta los avisos de restablecimiento hasta que la cobertura esté realmente disponible. Las averías notifican solo a barrios que efectivamente pierden el servicio; una segunda antena que mantenga cobertura evita el aviso de corte.

## API administrativa

Todas las rutas requieren `WORLD_ADMIN_TOKEN` y la cabecera `x-world-admin-token`.

| Ruta | Uso |
|---|---|
| `POST /api/admin/mobile-network/site` | Crear o actualizar una antena, sus Mbps, abonados, consumo, batería y recarga. |
| `POST /api/admin/mobile-network/coverage` | Vincular antena y barrio con señal, usuarios y tráfico de fondo. |
| `POST /api/admin/mobile-network/site-failure` | Registrar una avería de equipo, sistema eléctrico o backhaul y crear una orden de mantenimiento para técnicos de telecomunicaciones. |
| `GET /api/admin/mobile-network/sites?provinceId=...&localityId=...` | Consultar antenas, estado eléctrico, batería, barrios cubiertos, averías y progreso de reparación. |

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

- Modelar capacidad de transporte/backhaul más allá del tipo inicial de avería, cobertura por coordenadas, relieve, edificios, interferencias y conmutación entre celdas.
- Añadir telemetría/eventos históricos de potencia, uso de capacidad y degradación de cada antena.
- Crear panel visual de administración de antenas.
- Ejecutar pruebas de servidor, migraciones SQLite y typecheck.

No se han ejecutado `npm test`, `npm run typecheck`, `npm run build` ni GitHub Actions durante esta integración. Las pruebas unitarias están escritas, no verificadas en el runtime del servidor.
