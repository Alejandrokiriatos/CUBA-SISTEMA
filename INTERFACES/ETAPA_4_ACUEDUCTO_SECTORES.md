# Acueducto por sectores: depósitos, bombeo y pérdidas

El motor de sectores ahora cuenta con cálculo, persistencia SQLite y rutas administrativas. Los valores son parámetros configurables de simulación, no mediciones reales de redes cubanas.

## Funcionamiento

- Combina suministro recibido desde el acueducto local, reserva secundaria y bombeo desde una fuente del barrio.
- La estación utiliza la potencia de red o la potencia de respaldo cuando hay apagón.
- La condición de tuberías determina la presión; una tubería totalmente fallida bloquea la entrada de agua, detiene el bombeo hacia el sector y conserva su reserva aislada. El factor de fugas reduce el volumen que llega a los hogares.
- Una válvula cerrada o una condición de tubería del 0% aíslan el sector y conservan su reserva local; el reparto central tampoco asigna caudal a esa rama.
- Calcula volumen entregado, pérdidas, demanda no cubierta, presión, cobertura y activación del respaldo.
- La liquidación se limita a siete días de tiempo transcurrido y persiste el volumen remanente.
- El volumen de producción disponible para los sectores equipados se liquida una sola vez por localidad e intervalo y se asigna según la demanda, la prioridad configurada y la capacidad residual de las rutas físicas; las bifurcaciones no reutilizan caudal de una troncal ya consumido.
- Si un sector no tiene equipo secundario, conserva el comportamiento anterior de válvula y condición de tuberías.

## Persistencia

Tabla `locality_water_sector_equipment`:
- Provincia, localidad y barrio.
- Capacidad y volumen actual del depósito.
- Capacidad de fuente local y demanda diaria.
- Potencia de bomba y respaldo.
- Energía requerida por metro cúbico.
- Factor de fugas y marca de última liquidación.

La tabla depende de `locality_water_sectors`; al eliminar un sector, su equipo secundario se elimina por cascada.

## API administrativa

Todas las rutas requieren `WORLD_ADMIN_TOKEN` y la cabecera `x-world-admin-token`.

| Ruta | Función |
|---|---|
| `POST /api/admin/water/sector-equipment` | Crear o actualizar depósito, fuente, bomba, respaldo, demanda y fugas de un barrio ya configurado. |
| `GET /api/admin/water/sector-equipment?provinceId=...&localityId=...` | Liquidar y consultar los equipos secundarios de una localidad. |

El endpoint ciudadano existente `GET /api/world/water` incorpora el estado del equipo secundario del barrio de residencia en `network.secondaryEquipment`, cuando está configurado. La consulta administrativa también devuelve el mismo cálculo persistido y añade `distribution` (volumen disponible/usado, pérdidas, demanda, entrega y déficit del intervalo) y `mainReservoir` (volumen restante/capacidad del depósito principal). La vista provincial liquida primero los sectores y después expone el resumen agregado de la localidad.

## Archivos

- `src/water-sector-network.ts`: reglas de simulación.
- `tests/water-sector-network.test.ts`: pruebas unitarias de bombeo, reserva, fugas, válvulas y valores inválidos.
- `src/database.ts`: persistencia SQLite.
- `src/server.ts`: API administrativa e integración con el estado ciudadano.

## Validación pendiente

No se ejecutaron `npm test`, `npm run typecheck` ni GitHub Actions. La API necesita validación local contra una copia de base de datos de prueba antes de considerarse verificada de extremo a extremo. No se debe configurar una estación para un barrio sin configurar primero el acueducto, el sector y su válvula.


## Red física por tramos (base de topología)

Se incorpora el primer modelo dirigido de tuberías entre nodos de infraestructura:
- Cada tramo tiene nodo de origen/destino, capacidad de transporte por hora, condición, fugas, válvula y estado activo.
- El motor busca una ruta disponible entre la fuente y el barrio, evita ciclos y respeta válvulas cerradas y tramos fuera de servicio.
- El caudal queda limitado por el cuello de botella de la ruta y las pérdidas se acumulan a través de cada tramo.
- La tabla SQLite `locality_water_pipe_segments` conserva los tramos por provincia/localidad.

**Estado actualizado:** el grafo físico, sus rutas administrativas, las averías/reparaciones por tramo y la asignación multipunto persistida ya están conectados al cálculo ciudadano y al ciclo de simulación. El modelo sigue siendo una simulación configurable, no una réplica hidráulica calibrada de la red real.


## Administración e integración inicial de tuberías

- `POST /api/admin/water/pipe-segments`: crea o actualiza un tramo con nodos, capacidad, condición, fugas, válvula y estado activo.
- `GET /api/admin/water/pipe-segments?provinceId=...&localityId=...`: lista los tramos de la localidad.
- Ambos endpoints exigen `WORLD_ADMIN_TOKEN` y `x-world-admin-token`.
- Cuando una localidad tiene tramos configurados, el suministro principal dirigido a un sector equipado se calcula desde el nodo `source` hasta `neighborhood:<nombre-del-barrio-en-minúsculas>`. Si no hay tramos físicos configurados, se crean conexiones directas virtuales por barrio, pero la producción/depósito sigue compartida y no se duplica.

Convención de nodos: el primer nodo de la red debe llamarse `source`; el nodo final de cada barrio equipado debe llamarse `neighborhood:<barrio>`. Los nodos intermedios son libres.

**Completado en bloques posteriores:** averías por ID de tramo, asignación multipunto con capacidad residual compartida, liquidación persistente y avisos ciudadanos de corte/restablecimiento. Sigue pendiente la validación end-to-end.


## Averías localizadas de tuberías

- La ruta `POST /api/admin/water/failure` acepta `pipeSegmentId` para `pipe_break` y `valve_failure`; se puede omitir `neighborhood` al apuntar a un tramo físico.
- Cada incidente queda asociado al ID del tramo (`asset_key = pipe:<id>`), permitiendo averías independientes en distintos puntos de una misma localidad.
- Al registrar la avería, el tramo queda fuera de servicio. El enrutador deja de utilizarlo; si existe una ruta alternativa válida, el agua puede circular por ella.
- Se genera una orden de mantenimiento para la empresa estatal de acueducto y el puesto `operario-acueducto`, usando el sistema existente de turnos y aportaciones.
- Al completar la orden, se restaura la condición, la válvula y el estado activo que tenía el tramo antes de la avería.
- SQLite recibe una migración aditiva con el ID del tramo y sus valores previos; no se reconstruyen ni borran incidentes anteriores.

**Pendiente:** pruebas end-to-end, validación de concurrencia con la base de datos real y unificación del presupuesto de agua del acueducto principal con los sectores equipados y los barrios que aún no tienen equipo secundario.


## Avisos de agua integrados en la bandeja del teléfono

- La categoría `water` se añade a la tabla de notificaciones existente mediante una migración SQLite que conserva IDs, textos, fechas y estado leído de todos los avisos anteriores.
- Las averías de acueducto generan avisos persistentes para los ciudadanos de la zona afectada; los avisos quedan disponibles aunque el jugador esté desconectado.
- Las averías de barrio notifican a residentes con vivienda registrada en ese barrio.
- Para una rotura de tramo, se comparan rutas hidráulicas con el tramo aislado y con su estado previo restaurado. Solo se avisa a barrios que pierden conectividad y no tienen una ruta alternativa disponible.
- Al completar la orden de mantenimiento, se notifica el restablecimiento a los mismos residentes afectados.
- La bandeja existente `GET /api/notifications` y sus acciones de lectura continúan sirviendo todos los avisos; no se crea una segunda bandeja.
- Los avisos de fallos de bomba o fuente se dirigen a la localidad.


## Motor multipunto de asignación hidráulica

Se añadió `src/water-network-allocation.ts` para repartir una producción disponible entre varios barrios usando capacidad compartida de tuberías:
- Ordena barrios por prioridad y desempata por identificador estable.
- Busca rutas simples disponibles, priorizando mayor eficiencia hidráulica (condición y fugas), luego menos tramos y finalmente orden estable por ID.
- Consume la capacidad residual de cada tramo una sola vez, aunque varias ramas compartan una tubería troncal.
- Aplica condición y fugas tramo a tramo; el agua perdida no se cuenta como entregada.
- Prueba rutas alternativas cuando una ruta anterior se satura.
- Limita el volumen total usado a la producción disponible de la fuente.
- Es una función pura y determinista: los mismos datos generan la misma distribución.

Pruebas escritas en `tests/water-network-allocation.test.ts` para troncal compartida, pérdidas, rutas alternativas, válvulas, prioridad, producción insuficiente y repetición determinista.

**Integración completada:** `getWaterSectorSnapshot` y `GET /api/admin/water/sector-equipment` leen la liquidación común de `locality_water_distribution_settlements`. `settleConfiguredWaterNetworks` actualiza la red cada 30 segundos aunque no haya jugadores conectados. La transacción SQLite inmediata liquida todos los equipos de la localidad, consume cada troncal una sola vez y guarda el resultado completo para las consultas posteriores. Las pruebas nuevas están escritas, pero todavía no se han ejecutado.


## Balance único del acueducto y los barrios equipados

El depósito principal ahora es la fuente común de la distribución secundaria, en lugar de volver a entregar a los barrios la producción diaria completa:

- El servidor suma la demanda diaria configurada en equipos secundarios y la trata como parte de la demanda total de la localidad. Si esa suma supera la demanda agregada de la localidad, prevalece la suma de los sectores.
- El acueducto principal liquida primero solo la demanda no sectorizada; la demanda de cada barrio equipado queda reservada para su propia estación secundaria.
- Después de cubrir la demanda no sectorizada, la red multipunto dispone del volumen restante del depósito principal más el excedente de producción que desbordaría su capacidad.
- Se utiliza primero ese excedente y después se descuenta del depósito principal el agua que realmente entró en las tuberías hacia los barrios. Las pérdidas en las tuberías también consumen agua del presupuesto.
- Al terminar la liquidación se persiste el depósito principal restante; un intervalo posterior empieza desde ese volumen y no vuelve a contar el agua anterior.
- La tabla de liquidaciones guarda demanda, entrega y demanda no cubierta de la localidad para consultar la cobertura agregada del intervalo. La presión agregada usa la entrega combinada (incluidas fuentes locales de los sectores) y el volumen restante del depósito principal; no depende solamente de la capacidad nominal de la planta central.

La regla presupone que la demanda de cada equipo secundario representa una parte de la demanda local agregada. Para localidades sin sectores equipados, el modelo principal conserva su demanda completa. Los pozos/fuentes locales configurados en cada estación secundaria siguen siendo fuentes adicionales independientes.

## Liquidación multipunto persistente

- Tabla `locality_water_distribution_settlements`: guarda el último intervalo liquidado, volumen de fuente disponible/usado, volumen entregado, pérdidas y resultado por barrio.
- `settleWaterLocalityDistribution` ejecuta una transacción SQLite inmediata por provincia/localidad. Todas las estaciones secundarias se liquidan en la misma operación y las consultas posteriores reutilizan el resultado persistido.
- La liquidación corre desde `settleConfiguredWaterNetworks` en el ciclo autónomo de 30 segundos; no depende de que un ciudadano abra el teléfono.
- Las capacidades de tubería en m³/h se convierten al volumen disponible del intervalo. Las capacidades residuales se comparten entre rutas, y las pérdidas de condición/fugas se descuentan tramo por tramo.
- `distribution_priority` controla el orden: valores mayores se sirven primero; los empates se resuelven por nombre de barrio. La ruta administrativa de equipos acepta `distributionPriority` entre 0 y 100.
- Si todavía no hay tramos físicos configurados, se usa una conexión directa virtual por barrio, conservando un único presupuesto de fuente compartido.
- Después de recibir agua de la red principal, cada sector aplica su reserva, bombeo local, respaldo eléctrico, válvula, demanda y fuga secundaria.

**Límite restante:** el balance conserva el volumen común entre acueducto principal y equipos secundarios. La lectura de contadores domésticos sigue siendo un libro de consumo asignado y no descuenta todavía cada aparato del depósito en tiempo real; tampoco hay balance por ramal interno de cada edificio.


## Robustez del cálculo de rutas

- El enrutador de ruta individual compara rutas alternativas y selecciona la que entrega mayor volumen efectivo; una ruta corta muy deteriorada no oculta una ruta paralela sana.
- El reparto multipunto prioriza rutas con menor pérdida acumulada antes de desempatar por longitud y orden estable.
- Ambos recorridos limitan la exploración a 5.000 expansiones para contener topologías densas o mal configuradas.
- Se añadieron pruebas unitarias para comparar una ruta corta dañada con una alternativa sana. Las pruebas siguen pendientes de ejecución local.
