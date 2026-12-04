# Etapa 4 — electricidad, combustible y agua

**Estado:** redes eléctricas, combustible de centrales y acueducto con sectorización inicial integrados al servidor.  
**Alcance:** simulación jugable. Las potencias, demandas, consumos, presiones y reservas configurables no son telemetría ni mediciones oficiales de las redes reales de Cuba.

## Generación y despacho eléctrico

- `src/power-grid-simulation.ts` calcula generación utilizable y distribuye kW entre circuitos.
- Cada unidad aporta según potencia, disponibilidad, combustible, condición técnica y estado operativo.
- El modo gestionado prioriza circuitos esenciales y después respeta prioridades administrativas.
- El respaldo de cada circuito solo cubre su demanda restante; no se cuenta como generación de la red.
- Los modos manual y rotativo conservan sus reglas específicas.
- Los cambios eléctricos se guardan en `locality_infrastructure` y generan eventos e incidencias.
- Los apagones desconectan cargadores domésticos y reducen la capacidad operativa de las empresas públicas.

## Almacenamiento eléctrico compartido

- `src/power-grid-storage.ts` modela energía almacenada en kWh, potencia de carga/descarga en kW y pérdidas por eficiencia.
- SQLite guarda cada batería provincial en `power_storage_units` y registra sus movimientos en `power_storage_events`.
- La ruta protegida `POST /api/admin/power-grid/storage-unit` crea o actualiza una batería: ubicación, capacidad, carga inicial, potencia máxima de salida/entrada, eficiencia y estado.
- En el modo de despacho `managed`, si la generación no cubre la demanda restante tras considerar el respaldo local, las baterías descargan dentro de su potencia máxima y energía disponible.
- Cuando hay excedente después de cubrir demanda y respaldo, las baterías se cargan sin superar su potencia máxima ni capacidad.
- Cada batería opera con un flujo firmado: positivo descarga; negativo carga. El servidor liquida la energía según el tiempo transcurrido y aplica eficiencia tanto al cargar como al descargar.
- El flujo se limita para no prometer más energía de la que la batería puede entregar o absorber durante el siguiente ciclo de 30 segundos.
- Si el servidor estuvo detenido, la liquidación histórica se limita a siete días y no crea energía ante marcas temporales futuras.
- Los cambios de carga y descarga dejan un historial en SQLite. El estado administrativo devuelve energía disponible, porcentaje, flujo y eventos recientes.
- Si la provincia abandona el modo gestionado o deshabilita todos sus circuitos gestionados, el servidor liquida el último intervalo y congela el flujo de las baterías para que no sigan cargando o descargando por accidente.
- El almacenamiento compartido está conectado al despacho gestionado. Los modos manual y rotativo todavía no lo utilizan.

## Combustible y mantenimiento de centrales

- `src/power-grid-fuel.ts` liquida el consumo de cada tanque por el tiempo que la unidad estuvo operativa.
- Los tanques se guardan en `power_generation_fuel_profiles`; los repostajes y consumos, en `power_generation_fuel_events`.
- El porcentaje de combustible que usa el despacho deriva del contenido persistente del tanque.
- La administración configura depósito, consumo horario y desgaste técnico por hora.
- El consumo y el desgaste se liquidan en un ciclo de servidor de 30 segundos, también cuando no hay jugadores conectados. El cálculo de recuperación tras una parada se limita a siete días.
- Si el desgaste lleva la condición al 45% o menos, el servidor crea una incidencia preventiva y pone la unidad en mantenimiento.
- La API protegida `POST /api/admin/power-grid/generation-unit/failure` registra averías mecánicas, eléctricas, de combustible y sobrecalentamiento. Las averías importantes ponen la unidad en mantenimiento; las críticas la dejan fuera de servicio.
- Las averías generan órdenes de reparación para el puesto `operario-electrico`. La reparación requiere empleo, turno, materiales y aportaciones de trabajo. Al completarse, recupera condición, restaura estado, cierra la incidencia y recalcula el despacho.
- El sector público cuenta ahora con una quinta empresa: `empresa-acueducto`, con empleo `operario-acueducto`, existencias propias de combustible y repuestos, dotación de personal y dependencia operativa de la electricidad.

## Logística de combustible por cisternas

- Los camiones de la flota pueden registrarse como cisternas en `power_fuel_tankers`.
- Las órdenes se persisten en `power_fuel_delivery_orders` y reservan espacio en el tanque destino y combustible del almacén.
- La salida requiere camión activo, cisterna disponible, ubicación correcta, combustible y capacidad de carga suficiente. El almacén se descuenta al despachar.
- El viaje utiliza las reglas actuales del juego: 15 segundos dentro de una provincia y 60 segundos entre provincias.
- El ciclo del servidor detecta las llegadas. La descarga llena el tanque de la central, registra el movimiento y libera la cisterna en su ubicación de destino.
- Las operaciones tienen claves idempotentes para evitar órdenes y movimientos duplicados.

### Flujo administrativo de una entrega

1. Crear un vehículo de tipo `truck` mediante `POST /api/admin/fleet/vehicles`.
2. Registrarlo como cisterna mediante `POST /api/admin/power-grid/fuel-tankers`.
3. Configurar el tanque del generador mediante `POST /api/admin/power-grid/generation-fuel-profile`. Para empezar vacío, usar `fuelLiters: 0`.
4. Crear una orden con `POST /api/admin/power-grid/fuel-deliveries`.
5. Despachar mediante `POST /api/admin/power-grid/fuel-deliveries/:orderId/dispatch`.
6. Consultar `GET /api/admin/power-grid/fuel-logistics` hasta que la orden llegue.
7. Descargar con `POST /api/admin/power-grid/fuel-deliveries/:orderId/unload`.

## Acueducto y contadores domésticos

- `src/water-system.ts` calcula producción, demanda atendida, demanda no cubierta, almacenamiento, presión y cobertura.
- Cada localidad tiene configuración persistente de fuente, demanda, depósito, potencia de bombeo, respaldo y condición de tuberías en `locality_water_infrastructure`.
- Un apagón detiene la bomba principal. El respaldo configurado permite una producción parcial y el depósito abastece mientras queda reserva.
- Las redes locales se actualizan en el ciclo de servidor de 30 segundos y al consultar la API. Los cambios de estado se registran en `locality_water_events`.
- Cada vivienda tiene un contador en `housing_water_meters` y lecturas históricas en `housing_water_meter_readings`. La asignación diaria inicial es un parámetro de juego de 0,25 m³; administración puede ajustarla por vivienda.
- El consumo doméstico se calcula como la participación de la vivienda dentro de la demanda agregada local, reducida por la presión del servicio. No se resta dos veces del depósito.
- `GET /api/world/water` y `GET /api/housing` muestran la disponibilidad, la presión del acueducto y la lectura del contador.

## Sectorización inicial por barrios y repartos

- `src/water-system.ts` incluye `calculateWaterSectorState`, que aplica la condición de las tuberías y el estado de una válvula al suministro de la localidad.
- SQLite persiste cada sector en `locality_water_sectors`, identificado por provincia, localidad y nombre del barrio/reparto.
- La condición técnica de la tubería reduce la presión y la cobertura. Una válvula cerrada aísla el sector sin apagar toda la red principal.
- Los cambios de presión/estado se guardan en `locality_water_sector_events`.
- Las averías localizadas de tubería o válvula, y las averías de bomba/fuente de la localidad, se registran en `locality_water_incidents`.
- La API protegida `POST /api/admin/water/failure` puede cerrar una válvula por rotura/avería, degradar la condición de una tubería o detener una bomba/fuente. Una misma zona o equipo no puede acumular averías abiertas duplicadas.
- Cada avería crea una orden para la nueva empresa estatal `empresa-acueducto`, asignada al puesto `operario-acueducto`. Los trabajadores usan el sistema de empleo y turnos, y consumen repuestos/combustible de su almacén al aportar trabajo.
- Al completar la reparación, el sistema restaura la condición previa de la tubería, vuelve a abrir la válvula o restituye la capacidad de bomba/fuente. La incidencia se cierra y el suministro se vuelve a calcular.
- La API `POST /api/admin/water/sector` configura una válvula y la condición de tuberías de un barrio. El servicio residencial usa el barrio de la vivienda para consultar su sector.
- `GET /api/admin/water/state?provinceId=...` devuelve la red local y los sectores configurados con su presión, condición, válvula e historial reciente.
- Si una residencia pertenece a un sector sin configurar, hereda el estado general de la localidad.

La sectorización evolucionó a una red física dirigida por tramos, con capacidad horaria, condición, fugas, válvulas, depósitos secundarios y bombeo por barrio. La asignación multipunto persistida se documenta en `INTERFACES/ETAPA_4_REPARTO_HIDRAULICO.md`.

## Empresas públicas y acueductos

El catálogo contiene cinco empresas públicas. Las empresas con dependencias de agua reciben la disponibilidad y presión local como factor operativo; una avería de acueducto o baja presión reduce su capacidad y añade restricciones. La nueva `Empresa de Acueductos` tiene una dependencia alta de electricidad para operar bombas y depósitos, y su propia capacidad no cae por la falta de agua que está intentando restablecer. Cuando una localidad no tiene red de agua configurada, el factor se omite para no inventar una interrupción.

## Rutas administrativas y ciudadanas

Todas las rutas administrativas requieren `WORLD_ADMIN_TOKEN` y la cabecera `x-world-admin-token`.

| Ruta | Función |
|---|---|
| `GET /api/admin/power-grid/state?provinceId=...` | Consulta centrales, circuitos, combustible, averías y empresas públicas. |
| `POST /api/admin/power-grid/province` | Configura parámetros provinciales del despacho. |
| `POST /api/admin/power-grid/circuit` | Configura demanda, prioridad, respaldo y modo de circuito. |
| `POST /api/admin/power-grid/generation-unit` | Registra o actualiza una unidad generadora. |
| `POST /api/admin/power-grid/storage-unit` | Configura una batería provincial compartida. |
| `POST /api/admin/power-grid/generation-unit/failure` | Registra una avería y abre su orden de reparación. |
| `POST /api/admin/power-grid/generation-fuel-profile` | Configura tanque, consumo y repostaje directo. |
| `POST /api/admin/power-grid/fuel-tankers` | Registra un camión como cisterna. |
| `GET /api/admin/power-grid/fuel-logistics?provinceId=...` | Consulta cisternas y órdenes. |
| `POST /api/admin/power-grid/fuel-deliveries` | Crea una orden de suministro. |
| `POST /api/admin/power-grid/fuel-deliveries/:orderId/dispatch` | Despacha una cisterna. |
| `POST /api/admin/power-grid/fuel-deliveries/:orderId/unload` | Descarga el combustible en la central. |
| `POST /api/admin/power-grid/fuel-deliveries/:orderId/cancel` | Cancela una orden pendiente. |
| `POST /api/admin/water/locality` | Configura el acueducto principal de una localidad. |
| `POST /api/admin/water/sector` | Configura válvula y condición de tuberías por barrio/reparto. |
| `POST /api/admin/water/failure` | Registra una rotura o avería de tubería, válvula, bomba o fuente y crea la orden laboral. |
| `GET /api/admin/water/state?provinceId=...` | Consulta redes y sectores de agua por localidad. |
| `GET /api/admin/water/meters?provinceId=...` | Consulta contadores domésticos. |
| `POST /api/admin/water/household-meter` | Ajusta asignación diaria de un contador. |
| `POST /api/admin/water/residence-connection` | Conecta o desconecta una vivienda. |
| `GET /api/world/power` | Consulta electricidad local. |
| `GET /api/world/water` | Consulta el acueducto del domicilio y contador. |

## Pruebas y validación

- `tests/power-grid-simulation.test.ts`: generación, prioridades, respaldo y despacho parcial.
- `tests/power-grid-fuel.test.ts`: consumo temporal, tanque vacío y límite de recuperación.
- `tests/power-grid-storage.test.ts`: carga/descarga con eficiencia, límites por energía y potencia del siguiente ciclo.
- `tests/server.integration.test.ts`: combustible, cisternas, averías y reparación de centrales, descarga/recarga de baterías y congelación del flujo al salir del modo gestionado; también agua residencial, contadores, sectorización y reparación del acueducto.
- `tests/water-system.test.ts`: bombeo, apagones, respaldo, almacenamiento, válvulas y tuberías deterioradas.
- `tests/public-enterprise-operations.test.ts`: dependencia empresarial del agua y la presión.
- `tests/server.integration.test.ts`: combustible, cisternas, averías de centrales, reparación de generadores, agua residencial, contadores, sectorización, averías de acueducto y reparación por operarios de agua.

**Validación pendiente:** las nuevas rutas, migraciones y pruebas de integración de estos bloques todavía no se han ejecutado. Tampoco se ha ejecutado el conjunto completo (`npm test` ni `npm run typecheck`). No se inició GitHub Actions para evitar consumir cuota de CI.

## Límites actuales

- Las capacidades, demandas, consumos, presiones y desgaste son parámetros de simulación; no son mediciones oficiales por circuito, barrio o vivienda.
- Los equipos secundarios, los tramos físicos, las averías por tramo y su reparación laboral están conectados al servidor.
- La asignación común evita duplicar la capacidad entre barrios equipados; sigue pendiente unificar ese presupuesto con el depósito/demanda agregados y todos los hogares de la localidad.
- Las averías de acueducto todavía tienen tipos y reglas iniciales. Faltan catálogos de piezas específicas, depósitos de repuestos, brigadas por turno y tiempos de reparación diferenciados.
- Faltan respaldo doméstico, integración del almacenamiento con los modos manual/rotativo, depósitos intermedios, rutas de retorno y planificación automática de cisternas.
- El panel visual de administración de redes y logística sigue pendiente; la configuración actual se realiza mediante APIs protegidas.

## Siguiente bloque

Completar el acueducto con averías localizadas en tramos, depósitos secundarios, bombas por sector y reparación de tuberías por trabajadores. Después ampliar la logística con depósitos intermedios y planificación de la flota cisterna.
