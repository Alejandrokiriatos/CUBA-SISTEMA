# Cuba Drak — Lista de preparación para beta

**Última revisión:** 4 de diciembre de 2026  
**Estado:** desarrollo activo; todavía no apto para beta pública.

Este documento convierte la meta de beta en condiciones verificables. No significa que las tareas marcadas como pendientes estén terminadas.

## Ya existe en el repositorio

- Backend web multijugador con cuentas, sesiones y personajes persistentes.
- Teléfono virtual, aplicaciones y comunicaciones SMS.
- Simulación provincial de electricidad y red móvil.
- Negocios privados, producción, nómina y costos operativos.
- Mercado, inventarios, almacenes y reposición entre localidades/provincias.
- Empresas estatales con mantenimiento, abastecimiento y contabilidad en desarrollo.
- Viajes, flotas y servicios del mundo.
- Comprobación HTTP de proceso: `GET /api/health`.
- Comprobación de disponibilidad de base de datos y esquema mínimo: `GET /api/ready`.

## Puertas obligatorias antes de una beta cerrada

| Puerta | Qué debe comprobarse | Estado |
|---|---|---|
| 1. Compilación | `npm run typecheck` y `npm run build` sin errores | Pendiente |
| 2. Pruebas | `npm test` completo, sin fallos | Pendiente |
| 3. Base de datos | Instalación nueva, actualización desde una base previa, reinicio y restauración de copia | Pendiente |
| 4. Cuentas | Registro, login, logout, sesión caducada y dos cuentas simultáneas | Pendiente |
| 5. Economía | Compras, ventas, transferencias, nóminas, caja insuficiente e idempotencia | Pendiente |
| 6. Mundo | Viajes, presencia, electricidad, Internet y ciclos autónomos | Pendiente |
| 7. Empresas | Producción, inventarios, abastecimiento y mantenimiento sin duplicados | Pendiente |
| 8. Interfaz | Recorrido completo en teléfono y escritorio; pantallas sin datos y errores | Pendiente |
| 9. Seguridad | HTTPS, secreto administrativo, límites de abuso y revisión de permisos | Pendiente |
| 10. Operación | Copias de seguridad, restauración, logs y comprobación `/api/ready` | Parcial |
| 11. Prueba cerrada | Grupo pequeño, incidencias registradas y correcciones prioritarias | Pendiente |

## Condiciones para abrir la beta

- No debe haber errores de compilación ni pruebas automáticas fallidas.
- No debe poder duplicarse dinero, objetos, compras, pagos o recompensas al repetir una solicitud.
- Ninguna operación económica debe dejar saldos o inventarios inconsistentes.
- Un reinicio del servidor no debe borrar progreso guardado.
- Los administradores deben poder recuperar el servicio y restaurar una copia de seguridad.
- Los jugadores deben poder completar el recorrido inicial sin ayuda técnica.
- La experiencia debe ser clara y entretenida para el público de 12 a 25 años: evitar pantallas recargadas y trámites innecesarios.

## Orden de trabajo recomendado

1. Cerrar typecheck, pruebas y compilación local.
2. Probar los recorridos principales de un jugador de principio a fin.
3. Corregir fallos económicos y de persistencia.
4. Completar la interfaz administrativa mínima para operar el mundo.
5. Hacer prueba cerrada y corregir bloqueos.
6. Solo entonces preparar la beta pública.

## Límites actuales

- El desarrollo 3D continúa aplazado; esta lista se centra en interfaz, backend y sistemas internos.
- No se debe consumir GitHub Actions para estas comprobaciones mientras la cuota esté limitada; ejecutar localmente.
- El documento no certifica que las funciones listadas estén libres de errores. La verificación real depende de las puertas anteriores.
