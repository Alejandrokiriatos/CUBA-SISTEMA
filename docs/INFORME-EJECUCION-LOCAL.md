# Informe de ejecución local — Cuba Drak

Fecha del informe original: 4 de diciembre de 2026  
Entorno reportado: Windows / PowerShell, Node.js 25.6.0, npm 11.8.0.

## Resultado comunicado desde el equipo local

Los siguientes resultados fueron comunicados por el administrador después de aplicar y probar las correcciones en su copia local:

| Comprobación | Resultado comunicado |
|---|---|
| `npm install` | Correcto; 132 paquetes |
| `npm run typecheck` | Correcto |
| `npm run build` | Correcto |
| `npm test` | 116 pruebas aprobadas, 0 fallidas |
| `npm start` | Servidor escuchando en `http://127.0.0.1:3000` y `http://192.168.0.2:3000` |

## Endpoints comprobados localmente

- `GET /api/health` — HTTP 200; servicio `cuba-drak-api`, versión `0.1.0`.
- `GET /api/ready` — HTTP 200; base de datos conectada y esquema listo.
- `GET /` — HTTP 200.
- `GET /manifest.webmanifest` — HTTP 200.
- Registro, inicio de sesión y `GET /api/world/services` — correctos.

## Correcciones incorporadas al repositorio

1. `src/server.ts`: eliminar la declaración duplicada de `updated_at` en `updatePublicEnterpriseStockPercentages`. La consulta no selecciona esa columna y el tipo ahora refleja que `notes` puede ser nulo.
2. `src/telecom-data.ts`: conservar el orden del ranking provincial publicado ordenando las observaciones por la posición de coincidencia en el documento.
3. `src/water-system.ts`: utilizar el volumen almacenado como piso de presión durante los intervalos sin liquidación y al comenzar un apagón, evitando que el agua reservada desaparezca visualmente antes de consumirse.
4. `tests/server.integration.test.ts`: ajustar las expectativas al comportamiento real de guardias NPC, financiar la tesorería eléctrica antes de pagar nómina, permitir que el mantenimiento preventivo eleve la condición, verificar el historial de mudanza y no fijar el número de empresas públicas a un valor obsoleto.

## Avisos externos no bloqueantes comunicados

- El importador del indicador nacional de Internet recibió HTTP 403.
- El importador del parte nacional de electricidad agotó el tiempo de espera.

Según el reporte local, estos fallos no detuvieron el servidor y la aplicación conservó en SQLite los últimos datos válidos.

## Seguridad de dependencias

Se comunicaron tres vulnerabilidades detectadas por `npm audit`: una alta y dos moderadas. No se ejecutó `npm audit fix --force`, porque la propuesta de actualización implicaba un cambio mayor incompatible con la versión de Fastify utilizada.

## Nota de verificación

Este documento conserva los resultados reportados por el administrador desde su equipo Windows. Los cambios incorporados al repositorio deben volver a comprobarse en una copia actualizada de `main`; no se considera que este informe sustituya una ejecución reciente de typecheck, build y pruebas sobre ese commit.
