# Acueducto por sectores: depósitos, bombeo y pérdidas

El motor de sectores ahora cuenta con cálculo, persistencia SQLite y rutas administrativas. Los valores son parámetros configurables de simulación, no mediciones reales de redes cubanas.

## Funcionamiento

- Combina suministro recibido desde el acueducto local, reserva secundaria y bombeo desde una fuente del barrio.
- La estación utiliza la potencia de red o la potencia de respaldo cuando hay apagón.
- La condición de tuberías determina la presión; el factor de fugas reduce el volumen que llega a los hogares.
- Una válvula cerrada aísla el sector y conserva su reserva local.
- Calcula volumen entregado, pérdidas, demanda no cubierta, presión, cobertura y activación del respaldo.
- La liquidación se limita a siete días de tiempo transcurrido y persiste el volumen remanente.
- La producción principal disponible se reparte provisionalmente a partes iguales entre los sectores que tengan equipo secundario; aún no es una distribución hidráulica por caudal, demanda ni topología.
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

El endpoint ciudadano existente `GET /api/world/water` incorpora el estado del equipo secundario del barrio de residencia en `network.secondaryEquipment`, cuando está configurado. La consulta administrativa también devuelve el mismo cálculo persistido.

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

**Límite de este bloque:** el motor y la persistencia ya existen, pero todavía no están conectados al cálculo ciudadano ni hay rutas administrativas para dibujar/editar el grafo. El reparto hidráulico real por barrios, incidencias por tramo y notificaciones se integrarán en los siguientes bloques.


## Administración e integración inicial de tuberías

- `POST /api/admin/water/pipe-segments`: crea o actualiza un tramo con nodos, capacidad, condición, fugas, válvula y estado activo.
- `GET /api/admin/water/pipe-segments?provinceId=...&localityId=...`: lista los tramos de la localidad.
- Ambos endpoints exigen `WORLD_ADMIN_TOKEN` y `x-world-admin-token`.
- Cuando una localidad tiene tramos configurados, el suministro principal dirigido a un sector equipado se calcula desde el nodo `source` hasta `neighborhood:<nombre-del-barrio-en-minúsculas>`. Si no hay tramos configurados se conserva el reparto anterior, evitando cortar redes que todavía no se han modelado.

Convención de nodos: el primer nodo de la red debe llamarse `source`; el nodo final de cada barrio equipado debe llamarse `neighborhood:<barrio>`. Los nodos intermedios son libres.

**Pendiente:** averías y órdenes de mantenimiento referidas a un ID de tramo, distribución multipunto sin repartir producción duplicada entre barrios, notificaciones y pruebas end-to-end.


## Averías localizadas de tuberías

- La ruta `POST /api/admin/water/failure` acepta `pipeSegmentId` para `pipe_break` y `valve_failure`; se puede omitir `neighborhood` al apuntar a un tramo físico.
- Cada incidente queda asociado al ID del tramo (`asset_key = pipe:<id>`), permitiendo averías independientes en distintos puntos de una misma localidad.
- Al registrar la avería, el tramo queda fuera de servicio. El enrutador deja de utilizarlo; si existe una ruta alternativa válida, el agua puede circular por ella.
- Se genera una orden de mantenimiento para la empresa estatal de acueducto y el puesto `operario-acueducto`, usando el sistema existente de turnos y aportaciones.
- Al completar la orden, se restaura la condición, la válvula y el estado activo que tenía el tramo antes de la avería.
- SQLite recibe una migración aditiva con el ID del tramo y sus valores previos; no se reconstruyen ni borran incidentes anteriores.

**Pendiente:** pruebas end-to-end y liquidación multipunto persistente por intervalo.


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
- Busca rutas simples disponibles, priorizando menos tramos y luego orden estable por ID.
- Consume la capacidad residual de cada tramo una sola vez, aunque varias ramas compartan una tubería troncal.
- Aplica condición y fugas tramo a tramo; el agua perdida no se cuenta como entregada.
- Prueba rutas alternativas cuando una ruta anterior se satura.
- Limita el volumen total usado a la producción disponible de la fuente.
- Es una función pura y determinista: los mismos datos generan la misma distribución.

Pruebas escritas en `tests/water-network-allocation.test.ts` para troncal compartida, pérdidas, rutas alternativas, válvulas, prioridad, producción insuficiente y repetición determinista.

**Importante:** este motor todavía no reemplaza la liquidación de `getWaterSectorSnapshot`. Falta ejecutarlo una sola vez por localidad e intervalo, persistir el resultado de esa liquidación en SQLite con protección frente a consultas concurrentes y hacer que todas las vistas ciudadanas lean el mismo reparto. Hasta integrar y validar esa parte, el acueducto multipunto no se considera terminado.
