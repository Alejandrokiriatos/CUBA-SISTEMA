# Etapa 4 — infraestructura eléctrica nacional

**Estado:** despacho provincial integrado; combustible de generadores persistente.  
**Alcance:** simulación jugable del país. Las cifras configurables no se presentan como telemetría real ni como reparto real de la red cubana.

## Motor de generación y distribución

- `src/power-grid-simulation.ts` calcula generación utilizable y distribuye kW entre circuitos.
- Cada unidad aporta según capacidad, disponibilidad, combustible, condición técnica y estado operativo.
- El servidor ordena circuitos esenciales primero y respeta prioridades administrativas.
- El respaldo local solo cubre la parte restante de la demanda de su circuito.
- Cada circuito devuelve generación asignada, respaldo usado, suministro total, porcentaje y estado.
- Los cálculos son deterministas: los mismos datos producen el mismo despacho.
- El motor está conectado a `getPowerGridSnapshot` en `src/server.ts`. Los modos manual y rotativo conservan su lógica propia; el modo gestionado utiliza el despacho compartido.

## Combustible persistente de generadores

- `src/power-grid-fuel.ts` liquida el consumo por tiempo transcurrido.
- Cada perfil de generador también permite configurar desgaste técnico por hora de operación. El desgaste se acumula solo cuando la unidad está en línea y tiene combustible.
- SQLite guarda los tanques en `power_generation_fuel_profiles`.
- Los repostajes y consumos se registran en `power_generation_fuel_events`.
- Los camiones cisterna son vehículos reales de la flota (`fleet_vehicles`) registrados en `power_fuel_tankers`.
- Las órdenes de suministro quedan persistidas en `power_fuel_delivery_orders` y reservan capacidad del tanque de destino.
- El despacho exige que el camión esté en el almacén de origen, sea un camión activo, tenga combustible y capacidad suficiente, y no esté asignado a otra entrega.
- La salida descuenta combustible del almacén de la Empresa Eléctrica en la misma transacción que marca la cisterna en tránsito.
- El servidor calcula el viaje con las reglas del juego: 15 segundos dentro de una provincia y 60 segundos entre provincias.
- Un ciclo del servidor marca automáticamente las entregas cuyo tiempo de llegada venció. La descarga llena el tanque del generador, registra el movimiento y libera la cisterna en su nueva ubicación.
- Las órdenes pendientes se pueden cancelar. Las repetidas con la misma clave idempotente no generan órdenes duplicadas.
- La ruta protegida `POST /api/admin/power-grid/generation-fuel-profile` configura el tanque y puede transferir combustible desde el almacén de la Empresa Eléctrica.
- El almacén se descuenta en la misma transacción que aumenta el tanque del generador.
- Las claves idempotentes evitan que repetir una solicitud de repostaje vuelva a descontar y acreditar el mismo combustible.
- Los generadores en línea consumen litros por hora. Los que están fuera de servicio o en mantenimiento no consumen.
- Un ciclo del servidor liquida los tanques cada 30 segundos, aunque no haya jugadores conectados. Al volver de una parada, el cálculo recupera hasta siete días y nunca consume más combustible del disponible.
- El porcentaje de combustible usado en el cálculo de generación se deriva del tanque persistente cuando hay un perfil configurado.
- El desgaste horario configurable reduce la condición técnica del generador. Al llegar al límite preventivo del 45%, el servidor crea una avería de desgaste y cambia la unidad a mantenimiento automáticamente.

## Averías y reparación de centrales

- La ruta protegida `POST /api/admin/power-grid/generation-unit/failure` permite informar averías mecánicas, eléctricas, de combustible o sobrecalentamiento, con severidad, pérdida de condición, trabajo necesario y materiales.
- Una avería importante pone el generador en mantenimiento; una crítica lo deja fuera de servicio. No se permite abrir varias averías activas para la misma unidad.
- Cada avería crea un registro en `power_generation_incidents` y una orden de trabajo para la Empresa Eléctrica, asignada al puesto `operario-electrico`.
- La orden aparece en el listado de trabajo de los empleados de esa localidad. La reparación exige empleo y turno compatibles, tiempo mínimo de turno, combustible y repuestos disponibles, y una aportación de trabajo.
- Al completar la orden, el servidor recupera la condición técnica registrada antes de la avería, restaura el estado anterior del generador, cierra la incidencia y recalcula el despacho eléctrico.
- Las incidencias y su orden asociada quedan visibles en `GET /api/admin/power-grid/state?provinceId=...`.

## API administrativa

Todas las rutas requieren `WORLD_ADMIN_TOKEN` en el entorno y la cabecera `x-world-admin-token`.

| Ruta | Función |
|---|---|
| `GET /api/admin/power-grid/state?provinceId=...` | Consulta red provincial, circuitos, unidades, tanques y operación de empresas públicas. |
| `POST /api/admin/power-grid/province` | Configura el modo y los parámetros provinciales. |
| `POST /api/admin/power-grid/circuit` | Configura circuito, demanda, prioridad, respaldo y modo. |
| `POST /api/admin/power-grid/generation-unit` | Registra o actualiza una unidad generadora. |
| `POST /api/admin/power-grid/generation-unit/failure` | Registra una avería, reduce condición y abre la orden de reparación. |
| `POST /api/admin/power-grid/generation-fuel-profile` | Configura tanque, consumo horario y repostaje desde el almacén estatal. |
| `POST /api/admin/power-grid/fuel-tankers` | Registra un camión activo como cisterna. |
| `GET /api/admin/power-grid/fuel-logistics?provinceId=...` | Consulta cisternas y órdenes de suministro. |
| `POST /api/admin/power-grid/fuel-deliveries` | Crea una orden y reserva capacidad del tanque destino. |
| `POST /api/admin/power-grid/fuel-deliveries/:orderId/dispatch` | Carga y despacha una cisterna. |
| `POST /api/admin/power-grid/fuel-deliveries/:orderId/unload` | Descarga el combustible cuando la cisterna llegó. |
| `POST /api/admin/power-grid/fuel-deliveries/:orderId/cancel` | Cancela una orden todavía pendiente. |
| `POST /api/admin/water/locality` | Configura fuente, demanda, depósitos, bombas y respaldo de agua por localidad. |
| `GET /api/admin/water/state?provinceId=...` | Consulta presión, reserva y servicio de agua de las localidades configuradas. |
| `GET /api/admin/water/meters?provinceId=...` | Consulta contadores domésticos y lecturas acumuladas. |
| `POST /api/admin/water/household-meter` | Modifica la asignación diaria de un contador doméstico. |
| `POST /api/admin/water/residence-connection` | Conecta o desconecta el servicio de agua de una residencia. |
| `GET /api/world/water` | Consulta la red de agua de la residencia y el contador del ciudadano. |

Los ciudadanos consultan el resultado local mediante `GET /api/world/power`. Cuando cambia la disponibilidad, el servidor actualiza `locality_infrastructure`, registra eventos e incidencias, desconecta cargadores domésticos si hay apagón y recalcula las operaciones de las empresas públicas afectadas.

## Flujo administrativo de una entrega

1. Crear un vehículo de flota de tipo `truck` mediante `POST /api/admin/fleet/vehicles`.
2. Registrar ese vehículo como cisterna con `POST /api/admin/power-grid/fuel-tankers`, indicando capacidad en litros y localidad inicial.
3. Crear el tanque del generador con `POST /api/admin/power-grid/generation-fuel-profile`. Para crear un tanque vacío, usar `fuelLiters: 0`.
4. Crear una orden con `POST /api/admin/power-grid/fuel-deliveries`, indicando provincia y código del generador, almacén de origen, litros y una clave idempotente única.
5. Despachar con `POST /api/admin/power-grid/fuel-deliveries/:orderId/dispatch` y el `tankerId`.
6. Consultar `GET /api/admin/power-grid/fuel-logistics` hasta que el estado de la orden sea `arrived`.
7. Descargar con `POST /api/admin/power-grid/fuel-deliveries/:orderId/unload`. El tanque, el porcentaje de combustible del generador, el historial y la posición de la cisterna se actualizan.

La ruta de descarga no permite superar la capacidad del tanque. Las órdenes pendientes reservan la capacidad de destino y el combustible disponible del almacén; cancelar una orden pendiente libera esas reservas. El control está implementado como API administrativa: el panel visual de logística queda para una iteración posterior.

## Pruebas añadidas

- `tests/power-grid-simulation.test.ts`: unidades, combustible, condición, prioridad esencial, desempate, respaldo y entradas inválidas.
- `tests/power-grid-fuel.test.ts`: consumo por tiempo, unidad apagada, tanque vacío, límite de recuperación y marcas temporales futuras.
- `tests/water-system.test.ts`: bombeo, consumo agregado, cortes eléctricos, respaldo y límites de depósito.
- `tests/public-enterprise-operations.test.ts`: dependencia de empresas estatales ante baja presión o falta de agua.
- `tests/server.integration.test.ts`: transferencia directa, consumo del tanque, cisterna, averías, reparación, desgaste preventivo, configuración de acueducto, medidor doméstico, acometida y efecto de la falta de agua sobre empresas públicas.

La comprobación local aislada previa cubrió solamente los dos módulos puros de cálculo. **Las nuevas rutas del servidor, las migraciones y las pruebas de integración añadidas en este bloque todavía no se han ejecutado**; tampoco se ha ejecutado el conjunto completo del repositorio (`npm test` ni `npm run typecheck`). No se inició GitHub Actions para evitar consumir cuota de CI.

## Límites actuales

- La capacidad, demanda, prioridad, consumo horario y desgaste técnico son parámetros configurables de simulación.
- Los datos públicos disponibles no permiten inferir la asignación exacta de generación por vivienda, barrio o circuito.
- La logística implementa viajes directos almacén-generador. Todavía faltan depósitos intermedios, programación de flota, asignación automática de turnos y rutas de retorno.
- La primera versión de averías y reparación está conectada al empleo de operario eléctrico; faltan contratos preventivos, catálogo de piezas específicas, cuadrillas, tiempo de reparación variable y averías distintas según tecnología de cada central.
- Faltan almacenamiento eléctrico compartido, respaldo doméstico y medición individual por contador.
## Acueducto, bombeo y contadores residenciales

- `src/water-system.ts` calcula producción de agua, consumo agregado, almacenamiento, demanda no cubierta, presión y cobertura de suministro.
- SQLite persiste una red de agua por localidad en `locality_water_infrastructure`, con fuente, capacidad diaria, demanda, depósito, bombas, respaldo y condición de tuberías.
- Los cortes eléctricos detienen el bombeo principal. Un respaldo configurable puede mantener una capacidad parcial de bombeo.
- El servidor liquida cada red de agua en el ciclo de infraestructura de 30 segundos y también cuando un ciudadano o administrador consulta su estado.
- Los cambios de estado quedan en `locality_water_events`; los resultados muestran presión, volumen almacenado, producción y demanda no cubierta.
- Administración puede configurar una localidad con `POST /api/admin/water/locality` y consultar todas las redes de una provincia con `GET /api/admin/water/state?provinceId=...`.
- Los ciudadanos consultan su servicio con `GET /api/world/water`. La pantalla de vivienda añade disponibilidad, presión y consumo del contador.
- Cada residencia tiene un contador persistente en `housing_water_meters`. El historial de lecturas queda en `housing_water_meter_readings`.
- Cada contador tiene una asignación diaria configurable (el valor inicial de juego es 0,25 m³/día). La lectura se reduce según presión y disponibilidad del servicio.
- El contador registra la parte residencial del consumo agregado ya descontado por la red de la localidad; no resta dos veces el volumen del depósito.
- Administración puede consultar contadores con `GET /api/admin/water/meters?provinceId=...`, ajustar la asignación con `POST /api/admin/water/household-meter` y conectar/desconectar una vivienda con `POST /api/admin/water/residence-connection`.
- Las empresas públicas ya consideran la disponibilidad y presión del agua como dependencia adicional. Una interrupción o baja presión reduce su capacidad operativa y añade restricciones.
- Estos valores son parámetros de simulación configurables; no son mediciones reales de acueductos o viviendas cubanas.



## Siguiente bloque de la etapa 4

Dividir las redes de agua por barrios/repartos y sectores de presión, con depósitos, válvulas y roturas reparables. Después ampliar el abastecimiento de combustible con depósitos intermedios y planificación automática de cisternas.
