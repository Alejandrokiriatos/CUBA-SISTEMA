# Reparto hidráulico multipunto — motor de asignación

Este bloque añade un motor puro para distribuir un volumen disponible entre varios barrios sin contar dos veces el caudal de una tubería compartida.

## Regla de reparto
- Se procesa mayor prioridad primero; los empates se resuelven por identificador estable.
- Para cada barrio se prueban rutas simples disponibles, primero las de menos tramos y luego por identificador.
- La capacidad residual de cada tramo se consume una sola vez durante la liquidación, incluso cuando varias rutas comparten una tubería.
- La condición y las fugas reducen el volumen que sale de cada tramo; el volumen perdido no llega al barrio.
- La asignación total nunca puede superar el volumen disponible de la fuente ni la capacidad residual de los tramos.
- La función es determinista y sin efectos secundarios: repetir los mismos parámetros produce el mismo resultado.

## Archivos
- `src/water-network-allocation.ts`: asignación multipunto con rutas alternativas y capacidad compartida.
- `tests/water-network-allocation.test.ts`: pruebas de troncal compartida, pérdidas, rutas alternativas, válvulas, prioridad, demanda superior a producción e idempotencia determinista.

## Límite de integración
Este motor todavía no sustituye la liquidación actual de `getWaterSectorSnapshot`. Para conectarlo de forma segura hay que ejecutar una liquidación única por localidad e intervalo, guardar el resultado por intervalo en SQLite y hacer que las consultas ciudadanas lean esa liquidación, no que vuelvan a repartir el volumen. No se declara terminada la integración hidráulica hasta completar esa persistencia y sus pruebas de concurrencia.

Los parámetros son de simulación y no representan telemetría oficial cubana.
