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
