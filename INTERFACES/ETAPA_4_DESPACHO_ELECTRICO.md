# Etapa 4 — despacho eléctrico provincial

**Estado:** motor determinista conectado al cálculo de la red persistente.  
**Alcance:** simulación del juego; no representa telemetría ni reparto real de la red cubana.

## Qué quedó implementado

- `src/power-grid-simulation.ts`: motor puro de generación y despacho en kW.
- `src/power-grid-fuel.ts`: cálculo determinista del consumo de combustible por tanque y tiempo transcurrido.
- Cálculo de generación disponible por unidad usando potencia nominal, disponibilidad, combustible, condición del equipo y estado operativo.
- Despacho de circuitos por prioridad: primero los esenciales (prioridades 1 y 2 en el modelo), luego los demás.
- Desempate determinista por identificador del circuito.
- Respaldo local aplicado únicamente a la demanda que no cubra la generación asignada.
- Resultado por circuito: generación asignada, respaldo utilizado, suministro total, porcentaje y estado (`normal`, `restricted`, `outage`).
- Integración desde `getPowerGridSnapshot` en `src/server.ts` para el modo `managed`.
- El motor utiliza los registros persistentes existentes en SQLite: `province_power_grid`, `locality_power_circuits` y `power_generation_units`.
- Los circuitos con modo manual o rotativo explícito quedan fuera del fondo de despacho gestionado.
- El snapshot devuelve además generación asignada, respaldo, suministro y déficit provincial para diagnóstico.

## API administrativa existente

Todas las rutas de administración requieren `WORLD_ADMIN_TOKEN` y la cabecera `x-world-admin-token`.

- `GET /api/admin/power-grid/state?provinceId=...`: consulta estado provincial, circuitos, unidades y capacidad operativa de empresas públicas.
- `POST /api/admin/power-grid/province`: configura modo provincial y parámetros de simulación.
- `POST /api/admin/power-grid/circuit`: configura circuito, prioridad, demanda, respaldo y modo.
- `POST /api/admin/power-grid/generation-unit`: registra o actualiza una unidad generadora.

Los ciudadanos consultan su estado local mediante `GET /api/world/power`. Los cambios de disponibilidad resultantes se guardan en `locality_infrastructure`, generan eventos e incidencias, desconectan cargadores domésticos cuando corresponde y actualizan la operación de las empresas públicas.

## Reglas de cálculo

1. La generación utilizable de cada unidad es su capacidad en kW multiplicada por disponibilidad, combustible y condición técnica.
2. Las unidades fuera de servicio no aportan generación.
3. Se atienden primero los circuitos esenciales.
4. Dentro de cada grupo, la prioridad más alta del motor precede a la siguiente; el servidor traduce la escala administrativa 1–5 para conservar la regla de que 1 es la prioridad más alta.
5. El respaldo de cada circuito solo cubre la parte restante de su propia demanda; no se cuenta como generación nacional.
6. La capacidad no utilizada por un circuito pasa al siguiente.
7. Los mismos datos producen los mismos resultados; no se usa aleatoriedad en el reparto.

## Pruebas añadidas

`tests/power-grid-simulation.test.ts` cubre disponibilidad, combustible, condición, unidades fuera de servicio, prioridad esencial, desempate, respaldo y entradas inválidas.

Las pruebas deben ejecutarse localmente con `npm test` y el proyecto debe superar `npm run typecheck`. No se ha ejecutado GitHub Actions para evitar consumir cuota de CI.

## Limitaciones que permanecen

- Los valores por central, demanda, circuito y prioridad son parámetros de simulación configurables.
- Las fuentes públicas nacionales y provinciales no permiten deducir la asignación exacta de MW a cada barrio o circuito.
- La asignación actual es determinista, no un flujo físico de electrones ni una simulación de ingeniería de red.
- Falta ampliar el sistema con combustible como inventario consumible en el tiempo, mantenimientos programados, averías de unidades, almacenamiento y respaldo compartido.
- La conexión con agua y saneamiento todavía está pendiente.

## Próximo bloque

Conectar el combustible de las unidades a inventarios y órdenes de abastecimiento de las empresas públicas. Después extender los efectos de electricidad a bombeo de agua, refrigeración, antenas y transporte.
