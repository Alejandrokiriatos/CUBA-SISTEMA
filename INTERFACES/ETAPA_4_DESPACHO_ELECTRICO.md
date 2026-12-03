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
- SQLite guarda los tanques en `power_generation_fuel_profiles`.
- Los repostajes y consumos se registran en `power_generation_fuel_events`.
- La ruta protegida `POST /api/admin/power-grid/generation-fuel-profile` configura el tanque y puede transferir combustible desde el almacén de la Empresa Eléctrica.
- El almacén se descuenta en la misma transacción que aumenta el tanque del generador.
- Las claves idempotentes evitan que repetir una solicitud de repostaje vuelva a descontar y acreditar el mismo combustible.
- Los generadores en línea consumen litros por hora. Los que están fuera de servicio o en mantenimiento no consumen.
- Un ciclo del servidor liquida los tanques cada 30 segundos, aunque no haya jugadores conectados. Al volver de una parada, el cálculo recupera hasta siete días y nunca consume más combustible del disponible.
- El porcentaje de combustible usado en el cálculo de generación se deriva del tanque persistente cuando hay un perfil configurado.

## API administrativa

Todas las rutas requieren `WORLD_ADMIN_TOKEN` en el entorno y la cabecera `x-world-admin-token`.

| Ruta | Función |
|---|---|
| `GET /api/admin/power-grid/state?provinceId=...` | Consulta red provincial, circuitos, unidades, tanques y operación de empresas públicas. |
| `POST /api/admin/power-grid/province` | Configura el modo y los parámetros provinciales. |
| `POST /api/admin/power-grid/circuit` | Configura circuito, demanda, prioridad, respaldo y modo. |
| `POST /api/admin/power-grid/generation-unit` | Registra o actualiza una unidad generadora. |
| `POST /api/admin/power-grid/generation-fuel-profile` | Configura tanque, consumo horario y repostaje desde el almacén estatal. |

Los ciudadanos consultan el resultado local mediante `GET /api/world/power`. Cuando cambia la disponibilidad, el servidor actualiza `locality_infrastructure`, registra eventos e incidencias, desconecta cargadores domésticos si hay apagón y recalcula las operaciones de las empresas públicas afectadas.

## Pruebas añadidas

- `tests/power-grid-simulation.test.ts`: unidades, combustible, condición, prioridad esencial, desempate, respaldo y entradas inválidas.
- `tests/power-grid-fuel.test.ts`: consumo por tiempo, unidad apagada, tanque vacío, límite de recuperación y marcas temporales futuras.
- `tests/server.integration.test.ts`: transferencia de combustible, repetición idempotente, saldo del almacén y consumo del tanque.

Se hizo una comprobación local aislada de compilación estricta y aserciones para los dos módulos puros de cálculo. **No se ha ejecutado el conjunto completo del repositorio** (`npm test` ni `npm run typecheck`). Tampoco se inició GitHub Actions para no consumir cuota de CI.

## Límites actuales

- La capacidad, demanda, prioridad y consumo horario de combustible son parámetros configurables de simulación.
- Los datos públicos disponibles no permiten inferir la asignación exacta de generación por vivienda, barrio o circuito.
- El repostaje ya mueve combustible desde el almacén al tanque, pero todavía no existen camiones cisterna, rutas, depósitos intermedios ni órdenes automáticas de suministro.
- Faltan mantenimiento programado y averías temporizadas de centrales, almacenamiento eléctrico compartido, respaldo doméstico y medición individual por contador.
- Falta extender los efectos eléctricos a bombeo de agua, refrigeración, antenas y transporte.

## Siguiente bloque de la etapa 4

Construir la logística de combustible: órdenes de suministro, flota cisterna, capacidad de carga, rutas, tiempos de entrega, descarga en depósitos y reposición verificable del almacén. Después conectaremos las afectaciones eléctricas con agua, telecomunicaciones y comercios.
