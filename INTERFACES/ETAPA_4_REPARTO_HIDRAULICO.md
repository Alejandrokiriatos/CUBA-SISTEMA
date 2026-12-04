# Reparto hidráulico multipunto — integrado al servidor

## Funcionamiento

- `src/water-network-allocation.ts` distribuye la producción disponible entre barrios equipados.
- La demanda se ordena por prioridad (0–100); una prioridad alta recibe agua antes. Los empates se resuelven por identificador de barrio.
- El motor encuentra rutas dirigidas simples, prefiere menos tramos y desempata por los identificadores de las tuberías.
- Cada tubería consume su capacidad residual una sola vez durante el intervalo, aunque varias rutas compartan una troncal.
- Condición y fugas reducen el volumen que sale de cada tramo. La capacidad hidráulica de cada tramo se convierte de m³/h al volumen de ese intervalo.
- Cuando una ruta se satura, el algoritmo intenta rutas alternativas. No usa segmentos cerrados ni inactivos.
- El volumen usado de la fuente nunca supera el presupuesto asignado al motor en esa liquidación.

## Persistencia y ejecución autónoma

- `locality_water_distribution_settlements` guarda el intervalo liquidado, fuente disponible/usada, agua entregada, pérdidas y estado de cada barrio en JSON.
- `settleWaterLocalityDistribution` liquida todos los equipos de una localidad dentro de una transacción SQLite inmediata.
- `getWaterSectorSnapshot` y `GET /api/admin/water/sector-equipment` leen la misma liquidación guardada; una consulta repetida no reparte de nuevo el volumen ya liquidado.
- `settleConfiguredWaterNetworks` ejecuta la simulación cada 30 segundos incluso cuando no hay jugadores conectados.
- Si no hay tramos configurados, el servidor crea conexiones directas virtuales hacia los barrios equipados, manteniendo un solo presupuesto compartido de fuente.
- El API administrativo `POST /api/admin/water/sector-equipment` permite configurar `distributionPriority` entre 0 y 100. Si se omite al editar un equipo existente, conserva la prioridad configurada.

## Archivos

- `src/water-network-allocation.ts`: asignación multipunto y capacidad compartida.
- `tests/water-network-allocation.test.ts`: troncal compartida, pérdidas, rutas alternativas, válvulas, prioridades, producción insuficiente y determinismo.
- `src/database.ts`: tabla de liquidación y migración aditiva de prioridad.
- `src/server.ts`: transacción, lectura ciudadana/administrativa y ciclo autónomo.

## Límites que permanecen

El balance evita duplicaciones entre sectores equipados y ramas de la red física. Todavía falta integrar el depósito y la demanda agregados de `locality_water_infrastructure` con las viviendas y sectores sin equipo secundario en un presupuesto hidráulico único para toda la localidad. El algoritmo es una asignación secuencial determinista por prioridad, no un solucionador hidráulico de máxima circulación ni un gemelo digital de una red real.

Los valores de producción, demanda, capacidad y pérdidas son parámetros de simulación, no telemetría oficial de Cuba.

## Validación

Las pruebas unitarias están escritas, pero en esta sesión no se han ejecutado `npm test`, `npm run typecheck`, `npm run build` ni GitHub Actions. La integración debe verificarse localmente contra una copia de la base SQLite antes de habilitarla como simulación de producción.
