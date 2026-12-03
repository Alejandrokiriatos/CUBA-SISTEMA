# Etapa 4 — electricidad, combustible y agua

**Estado:** sistemas persistentes conectados al servidor; integración de mantenimiento, logística y agua en primera versión.  
**Alcance:** simulación de juego. Las potencias, demandas, consumos, presiones y reservas configurables no son telemetría oficial ni mediciones de las redes reales de Cuba.

## Generación y despacho eléctrico

- `src/power-grid-simulation.ts` calcula generación utilizable y distribuye kW entre circuitos.
- Cada unidad aporta según potencia, disponibilidad, combustible, condición técnica y estado operativo.
- El modo gestionado prioriza circuitos esenciales y después usa prioridades de administración.
- El respaldo de un circuito solo cubre su demanda restante; no se cuenta como generación de la red.
- El modo manual y el rotativo conservan sus reglas específicas.
- El servidor actualiza `locality_infrastructure` y crea eventos/incidencias cuando cambia la disponibilidad.
- Los apagones desconectan cargadores domésticos y reducen la capacidad operativa de las empresas públicas afectadas.

## Combustible de las centrales

- `src/power-grid-fuel.ts` liquida el consumo de cada tanque según las horas que el generador estuvo en línea.
- Los tanques quedan guardados en `power_generation_fuel_profiles`; los repostajes y consumos quedan en `power_generation_fuel_events`.
- El porcentaje de combustible que usa el despacho se calcula desde el contenido real del tanque configurado.
- La administración configura el depósito y el consumo horario en `POST /api/admin/power-grid/generation-fuel-profile`.
- El repostaje directo transfiere combustible del almacén de la Empresa Eléctrica al tanque con una operación idempotente.
- Un trabajador del servidor liquida el consumo cada 30 segundos, aunque no haya jugadores conectados. Tras una parada del servidor, la recuperación del consumo se limita a siete días.
- Cada perfil puede incluir desgaste técnico por hora. Solo se acumula cuando el generador está encendido y tiene combustible.
- Al llegar al umbral preventivo del 45% de condición, se abre automáticamente una incidencia de desgaste y la unidad pasa a mantenimiento.

## Averías y reparación mediante empleo

- `POST /api/admin/power-grid/generation-unit/failure` permite reportar averías mecánicas, eléctricas, de combustible y sobrecalentamiento.
- Una avería importante pone el generador en mantenimiento; una crítica lo deja fuera de servicio. Una unidad no puede acumular averías abiertas duplicadas.
- Cada incidencia se guarda en `power_generation_incidents` y genera una orden de reparación para la Empresa Eléctrica, asignada al puesto `operario-electrico`.
- La orden aparece en el sistema laboral. Repararla requiere empleo compatible, turno activo, tiempo mínimo, combustible, repuestos y aportaciones de trabajo.
- Al completar el trabajo, el servidor cierra la incidencia, recupera la condición anterior a la avería, restaura el estado operativo previo y recalcula el despacho.
- El estado y las incidencias se consultan en `GET /api/admin/power-grid/state?provinceId=...`.

## Logística de combustible por cisternas

- Los camiones de la flota se pueden registrar como cisternas en `power_fuel_tankers`.
- Las órdenes se guardan en `power_fuel_delivery_orders` y reservan espacio en el tanque de destino.
- El despacho requiere cisterna activa, tipo camión, ubicación correcta, combustible y capacidad de carga suficientes.
- Al salir, el almacén de origen se descuenta dentro de la misma transacción que pone el vehículo en tránsito.
- Los viajes usan las reglas actuales del juego: 15 segundos dentro de una provincia y 60 segundos entre provincias.
- El ciclo del servidor detecta las llegadas. La descarga incrementa el tanque de la central, registra el movimiento y libera la cisterna en la localidad de destino.
- Se pueden cancelar órdenes pendientes. Las claves idempotentes impiden crear órdenes repetidas.

### Flujo administrativo de una entrega

1. Crear un vehículo de flota de tipo `truck` mediante `POST /api/admin/fleet/vehicles`.
2. Registrarlo como cisterna con `POST /api/admin/power-grid/fuel-tankers`, indicando capacidad y ubicación inicial.
3. Crear el tanque del generador con `POST /api/admin/power-grid/generation-fuel-profile`. Para crear un tanque vacío, usar `fuelLiters: 0`.
4. Crear la orden con `POST /api/admin/power-grid/fuel-deliveries`, indicando generador, almacén de origen, cantidad y clave idempotente.
5. Despachar con `POST /api/admin/power-grid/fuel-deliveries/:orderId/dispatch` y el `tankerId`.
6. Consultar `GET /api/admin/power-grid/fuel-logistics` hasta que la orden aparezca como `arrived`.
7. Descargar con `POST /api/admin/power-grid/fuel-deliveries/:orderId/unload`.

## Acueducto, bombeo y contadores residenciales

- `src/water-system.ts` calcula producción, demanda atendida, demanda no cubierta, almacenamiento, presión y cobertura.
- Cada localidad puede tener fuente de agua, demanda diaria, depósito, bomba, respaldo eléctrico y condición de tuberías en `locality_water_infrastructure`.
- Los apagones detienen el bombeo principal. El respaldo configurado puede mantener una producción parcial, mientras el depósito abastece durante un tiempo.
- Un ciclo del servidor actualiza las redes de agua cada 30 segundos. Las transiciones de servicio quedan registradas en `locality_water_events`.
- `POST /api/admin/water/locality` configura la red local; `GET /api/admin/water/state?provinceId=...` consulta las localidades configuradas.
- Los ciudadanos consultan el suministro mediante `GET /api/world/water`; `GET /api/housing` incorpora presión y estado al panel de vivienda.
- Cada residencia tiene un contador persistente en `housing_water_meters`; las lecturas se guardan en `housing_water_meter_readings`.
- La asignación inicial es 0,25 m³/día como parámetro de juego y se puede modificar por vivienda. El consumo registrado se ajusta según la presión y la disponibilidad.
- El contador atribuye a la residencia una parte del consumo agregado de su localidad. No descuenta de nuevo el volumen del depósito, porque la demanda agregada ya se liquidó en la red local.
- Administración puede consultar contadores con `GET /api/admin/water/meters?provinceId=...`, ajustar asignaciones con `POST /api/admin/water/household-meter` y conectar/desconectar acometidas con `POST /api/admin/water/residence-connection`.
- La disponibilidad y presión del agua también afectan la capacidad operativa de las cuatro empresas públicas, añadiendo restricciones ante cortes o baja presión.

## Rutas administrativas y ciudadanas

Todas las rutas administrativas requieren `WORLD_ADMIN_TOKEN` y la cabecera `x-world-admin-token`.

| Ruta | Función |
|---|---|
| `GET /api/admin/power-grid/state?provinceId=...` | Consulta centrales, circuitos, combustible, averías y empresas públicas. |
| `POST /api/admin/power-grid/province` | Configura el modo y los parámetros provinciales. |
| `POST /api/admin/power-grid/circuit` | Configura demanda, prioridad, respaldo y modo de circuito. |
| `POST /api/admin/power-grid/generation-unit` | Registra o actualiza una unidad generadora. |
| `POST /api/admin/power-grid/generation-unit/failure` | Registra una avería y abre su orden de reparación. |
| `POST /api/admin/power-grid/generation-fuel-profile` | Configura tanque, consumo y repostaje directo. |
| `POST /api/admin/power-grid/fuel-tankers` | Registra un camión como cisterna. |
| `GET /api/admin/power-grid/fuel-logistics?provinceId=...` | Consulta cisternas y órdenes de combustible. |
| `POST /api/admin/power-grid/fuel-deliveries` | Crea una orden de suministro. |
| `POST /api/admin/power-grid/fuel-deliveries/:orderId/dispatch` | Despacha una cisterna. |
| `POST /api/admin/power-grid/fuel-deliveries/:orderId/unload` | Descarga en el tanque de la central. |
| `POST /api/admin/power-grid/fuel-deliveries/:orderId/cancel` | Cancela una orden pendiente. |
| `POST /api/admin/water/locality` | Configura fuente, demanda, depósito y bombeo de una localidad. |
| `GET /api/admin/water/state?provinceId=...` | Consulta estado de agua por localidad. |
| `GET /api/admin/water/meters?provinceId=...` | Consulta contadores domésticos. |
| `POST /api/admin/water/household-meter` | Ajusta la asignación de un contador. |
| `POST /api/admin/water/residence-connection` | Conecta o desconecta el servicio de una vivienda. |
| `GET /api/world/power` | Consulta el estado eléctrico de la localidad del ciudadano. |
| `GET /api/world/water` | Consulta el acueducto de su residencia y su contador. |

## Pruebas y validación

- `tests/power-grid-simulation.test.ts`: generación, prioridades, respaldo y despacho parcial.
- `tests/power-grid-fuel.test.ts`: consumo temporal, tanque vacío y límite de recuperación.
- `tests/water-system.test.ts`: bombeo, apagones, respaldo, depósito y límites de red.
- `tests/public-enterprise-operations.test.ts`: dependencia empresarial del agua y de la presión.
- `tests/server.integration.test.ts`: combustible, cisternas, averías, reparación laboral, agua residencial, contadores y efecto del agua sobre empresas públicas.

**Validación pendiente:** las nuevas rutas, migraciones y pruebas de integración de este bloque todavía no se han ejecutado. Tampoco se ha ejecutado el conjunto completo (`npm test` ni `npm run typecheck`). No se inició GitHub Actions para evitar consumir cuota de CI.

## Límites actuales

- Los valores de generación, demanda, consumo, presión y desgaste son parámetros de simulación; no corresponden a mediciones oficiales por circuito, barrio o vivienda.
- La red de agua está modelada por localidad, no por barrios o sectores internos. Faltan válvulas, tuberías, depósitos intermedios, roturas localizadas y presión diferenciada por reparto.
- Los contadores residenciales aún no registran el consumo detallado de cada aparato.
- Faltan contratos de mantenimiento preventivo, catálogos de piezas específicas, cuadrillas y averías diferentes por tecnología de central.
- Faltan almacenamiento eléctrico compartido, respaldo doméstico, rutas de retorno y planificación automática de cisternas.
- El panel visual de administración de redes y combustible sigue pendiente; el control actual se realiza mediante API protegidas.

## Siguiente bloque

Dividir el acueducto por barrios/repartos, sectores de presión, válvulas y depósitos, de forma que una avería pueda afectar a una zona sin cortar toda la localidad. Después ampliar depósitos intermedios y planificación de cisternas.
