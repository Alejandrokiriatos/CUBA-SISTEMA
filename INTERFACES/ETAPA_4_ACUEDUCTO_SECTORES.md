# Bloque de acueducto por sectores — ampliación de cálculo

Se añade un motor determinista para depósitos secundarios y estaciones de bombeo de barrios, separado del cálculo de la red principal.

## Alcance del bloque

- Combina agua recibida desde la red principal, reserva local y bombeo de una fuente secundaria.
- El bombeo depende de potencia eléctrica disponible o respaldo y de la capacidad de la fuente.
- Aplica condición de tuberías y factor de fugas antes de calcular el volumen entregado.
- Una válvula cerrada aísla el sector sin consumir su depósito ni afectar otros sectores.
- Calcula volumen entregado, pérdidas, demanda no cubierta, presión y cobertura.
- Limita valores inválidos y el intervalo de simulación a siete días.

## Archivos

- `src/water-sector-network.ts`
- `tests/water-sector-network.test.ts`

## Límites

Este bloque implementa y prueba las reglas de cálculo; todavía no crea tablas SQLite, endpoints administrativos ni una pantalla para configurar cada depósito/bomba. La integración persistente debe ser el siguiente bloque y conservar las rutas e identificadores existentes. Las cifras son parámetros de simulación, no telemetría real de barrios cubanos.
