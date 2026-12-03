# Etapa 4 — despacho eléctrico provincial

**Estado:** motor de cálculo inicial implementado; integración persistente pendiente.

## Qué se añadió

- `src/power-grid-simulation.ts`: cálculo de generación disponible por planta según potencia, combustible, condición del equipo y estado en línea.
- Despacho determinista de energía por circuitos provinciales.
- Prioridad para circuitos esenciales y desempate estable por identificador.
- Suministro parcial, déficit en MW, cobertura provincial y estado por circuito (`normal`, `restricted`, `outage`).
- Protección ante valores negativos, infinitos o no numéricos.
- `tests/power-grid-simulation.test.ts`: pruebas de combustible, avería, prioridad, suministro parcial y entradas inválidas.

## Regla de diseño

Los valores de potencia, demanda y prioridad son parámetros de simulación configurables. No representan el despacho real de la red cubana. Las observaciones nacionales públicas sirven como contexto y no se reparten artificialmente entre provincias ni circuitos.

## Qué falta para considerar terminado el módulo

1. Persistir plantas, circuitos, demanda y resultados en SQLite.
2. Conectar el despacho al ciclo del servidor y a la API de servicios por localidad.
3. Asociar cada localidad a circuitos y cada circuito a una provincia.
4. Registrar incidencias, mantenimientos, combustible y repuestos.
5. Aplicar los resultados a viviendas, empresas, antenas y cargadores.
6. Crear controles administrativos seguros para modificar parámetros y resolver averías.
7. Ejecutar typecheck, pruebas unitarias y pruebas de integración en un entorno local.

## Contrato del motor

La función `dispatchProvincialPower(generators, circuits)` es pura: no accede a la base de datos ni al reloj, y produce el mismo resultado para las mismas entradas. Esto permite probarla y reutilizarla desde el servidor sin introducir diferencias entre salas.

## Próximo bloque

Integrar este motor con SQLite y con el estado de electricidad que ya expone el servidor. Hasta completar esa conexión, las nuevas funciones no modifican todavía los apagones visibles en el juego.
