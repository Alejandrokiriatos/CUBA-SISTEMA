# Reparto hidráulico multipunto — integrado al servidor

## Funcionamiento

- `src/water-network-allocation.ts` distribuye el volumen disponible entre barrios equipados.
- La demanda se ordena por prioridad (0–100); una prioridad alta recibe agua antes. Los empates se resuelven por identificador de barrio.
- El motor encuentra rutas dirigidas simples, prefiere menos tramos y desempata por los identificadores de las tuberías.
- Cada tubería consume su capacidad residual una sola vez durante el intervalo, aunque varias rutas compartan una troncal.
- Condición y fugas reducen el volumen que sale de cada tramo. La capacidad hidráulica se convierte de m³/h al volumen del intervalo.
- Cuando una ruta se satura, el algoritmo intenta rutas alternativas. No utiliza segmentos cerrados ni inactivos.
- El volumen usado nunca supera el presupuesto de la fuente asignado a la liquidación.

## Balance único con el acueducto principal

El depósito principal `locality_water_infrastructure` ahora es la fuente común del reparto secundario:

1. El servidor suma la demanda configurada de los barrios con equipo secundario. Esa demanda se considera parte de la demanda agregada de la localidad; si la suma sectorial supera la demanda general, prevalece la suma sectorial.
2. El acueducto principal atiende primero la demanda no sectorizada.
3. Para los barrios equipados se ofrece el agua que queda en el depósito principal más la producción que desbordaría su capacidad.
4. La asignación usa primero el excedente; después descuenta del depósito principal el agua que consumió la red de tuberías, incluidas las pérdidas de transporte.
5. El saldo del depósito principal se persiste. El siguiente intervalo comienza con ese saldo y no reutiliza el volumen consumido anteriormente.
6. El resultado guarda demanda, entrega y déficit agregado, además del reparto individual.

Las fuentes locales de cada estación secundaria siguen siendo fuentes independientes y se incorporan a su depósito barrial por el motor de esa estación.

## Persistencia y ejecución autónoma

- `locality_water_distribution_settlements` guarda intervalo, fuente disponible/usada, volumen que entró por la red, pérdidas, demanda total, entrega total, demanda no cubierta y asignación por barrio.
- `settleWaterLocalityDistribution` liquida todos los equipos de una localidad dentro de una transacción SQLite inmediata.
- `getWaterSectorSnapshot` y `GET /api/admin/water/sector-equipment` leen la misma liquidación guardada; una consulta repetida no reparte de nuevo el volumen.
- `settleConfiguredWaterNetworks` ejecuta la simulación cada 30 segundos, incluso cuando no hay jugadores conectados.
- Si no hay tramos configurados, se utilizan conexiones directas virtuales hacia los barrios equipados, manteniendo un único presupuesto de fuente.
- `POST /api/admin/water/sector-equipment` permite configurar `distributionPriority` entre 0 y 100.

## Archivos y pruebas escritas

- `src/water-network-allocation.ts`: asignación multipunto, capacidad compartida y liquidación del depósito principal.
- `tests/water-network-allocation.test.ts`: troncal compartida, pérdidas, rutas alternativas, válvulas, prioridades, producción insuficiente, determinismo, uso primero del excedente y límites del depósito.
- `src/database.ts`: tabla de liquidación y columnas agregadas con migración aditiva.
- `src/server.ts`: separación de demanda principal/secundaria, transacción, reserva común, lecturas y ciclo autónomo.

## Límites que permanecen

- La demanda configurada del equipo secundario se asume incluida en la demanda diaria agregada del acueducto; los administradores deben evitar introducir la misma demanda dos veces con valores incompatibles.
- Los contadores domésticos todavía son un libro de consumo asignado/lecturas; no descuentan el consumo de cada aparato en tiempo real desde el depósito común.
- El algoritmo es una asignación secuencial determinista por prioridad, no un solucionador hidráulico de máxima circulación ni un gemelo digital de una red real.
- No modela todavía el reparto interno por edificio ni cada ramal de acometida.

Las cifras son parámetros configurables de simulación, no telemetría oficial de Cuba.

## Validación

Las pruebas unitarias están escritas, pero no se han ejecutado `npm test`, `npm run typecheck`, `npm run build` ni GitHub Actions. La integración requiere validación local contra una copia de la base SQLite antes de considerarse lista para producción.
