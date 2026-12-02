# Estado actual del desarrollo de interfaces

**Fecha:** 2 de diciembre de 2026  
**Rama:** `main`  
**Proyecto:** CUBA: SISTEMA

Este documento separa lo que ya está conectado al servidor de lo que solo tiene una pantalla de presentación. No se debe marcar una etapa completa hasta superar sus pruebas funcionales.

## Trabajo implementado

### Base del juego y cuenta — etapa 1, parcial
- Registro e inicio de sesión.
- Contraseñas almacenadas con Argon2id.
- Sesiones aleatorias guardadas mediante hash y cookie HttpOnly.
- Creación automática del personaje inicial.
- Cambio de nombre del personaje.
- Persistencia local con SQLite en modo WAL.
- Auditoría básica de eventos de cuenta y cambios.

**Pendiente:** recuperación de contraseña, verificación de correo, límites antiabuso, pruebas completas de flujos y preparación de base de datos para despliegue.

### País, localidades y viajes — etapa 2, parcial
- Catálogo inicial de 16 territorios: 15 provincias y el municipio especial Isla de la Juventud.
- Selector de provincia y localidad alimentado por la API.
- Ubicación del personaje persistente.
- Viajes guardados en el servidor.
- Duración de prueba: 15 segundos dentro de una provincia y 60 segundos entre provincias.
- Barra de progreso y confirmación de llegada en la interfaz.

**Pendiente:** ampliar y auditar destinos, mapa geográfico visual, puntos de interés validados, rutas y tarifas, cancelación y pruebas de concurrencia de viajes.

### Teléfono virtual — etapa 3, parcial
- Interfaz de dispositivo con pantalla de bloqueo, hora, pantalla de inicio y navegación entre aplicaciones.
- Estado de encendido persistente en servidor.
- Modelo básico inicial.
- Aplicación Ajustes con control de encendido/apagado.
- Aplicaciones de llamadas, contactos y SMS visibles como módulos en preparación, sin simular que ya envían comunicaciones.

**Pendiente:** catálogo de modelos y fabricantes ficticios, compra/cambio de dispositivo, instalación de aplicaciones y funcionamiento real de llamadas, contactos y mensajes.

### Batería y conectividad — etapa 4, parcial
- Batería persistente en servidor.
- Regla provisional: consume un punto porcentual cada seis minutos mientras el teléfono está encendido.
- La batería no baja cuando el teléfono está apagado.
- El teléfono no se puede encender con batería agotada.

**Pendiente:** carga, cargadores y puntos eléctricos, apagones, respaldo energético, cobertura móvil e internet como variables independientes, consumo por aplicación y datos locales con fecha de actualización.

### Presencia de jugadores — sistema inicial del servidor
- El cliente autenticado envía una señal de presencia cada 15 segundos.
- Una presencia se considera activa durante 45 segundos desde su última señal.
- El servidor determina la provincia y localidad desde el personaje; el cliente no puede declarar la ubicación de otro jugador.
- La interfaz muestra hasta 30 ciudadanos conectados en la misma localidad y el número total registrado.
- El servidor elimina registros muy antiguos y retira la presencia cuando se cierra la última sesión de una cuenta.

**Importante:** esto es presencia por localidad mediante solicitudes HTTP periódicas. Todavía no es sincronización multijugador en tiempo real: no hay posiciones 3D, movimiento compartido, avatares visibles, proximidad por coordenadas ni servidor WebSocket.

### Aplicación web instalable
- Manifest, icono SVG y opción de instalación cuando el navegador ofrece el evento de instalación.
- Service worker que mantiene en caché la interfaz estática.
- Las rutas `/api/` nunca se leen desde caché: los datos del juego siempre deben venir del servidor.
- El modo sin conexión permite cargar la carcasa visual, pero no iniciar sesión ni jugar sin backend.

## Interfaz disponible

La aplicación tiene:
- Acceso y creación de cuenta.
- Panel de inicio con ubicación, dispositivo y estado del servidor.
- Navegación inferior: Inicio, Teléfono, Chat, Mapa, Inventario y Perfil.
- Teléfono virtual con bloqueo, inicio, Ajustes y pantallas informativas de apps pendientes.
- Mapa de selección de provincia/localidad y estado del viaje.
- Panel de presencia de ciudadanos por localidad.
- Perfil con cambio de nombre y cierre de sesión.

Chat e Inventario muestran su estado de preparación; no tienen todavía operaciones reales.

## Pruebas y verificación

El flujo de CI de GitHub ejecuta:
1. Pruebas unitarias de catálogo geográfico, búsqueda de localidades, duración de viaje y cálculo de batería.
2. Comprobación de sintaxis de `public/app.js` y `public/sw.js`.
3. Lectura del manifest como JSON válido.
4. Typecheck de TypeScript.
5. Compilación del proyecto.

Las pruebas automatizadas no sustituyen una inspección visual real en móviles ni una prueba de concurrencia. Todavía no se ha validado la experiencia en dispositivos físicos, ni se ha medido el rendimiento con muchos jugadores.

## Arquitectura actual y límites

- Cliente: HTML, CSS y JavaScript adaptable.
- Servidor: TypeScript + Fastify.
- Datos locales de desarrollo: SQLite con claves foráneas y WAL.
- Autenticación: Argon2id y sesiones con cookie HttpOnly.
- La lógica sensible de cuenta, ubicación, batería, viaje y presencia se valida en el servidor.

No es todavía un servidor público escalable. No se ha migrado a PostgreSQL ni se han desplegado servidores de zona o un coordinador de presencia distribuido.

## Próximos bloques recomendados

1. Completar la etapa del teléfono: carga real, puntos de carga y disponibilidad eléctrica provincial.
2. Añadir cobertura y calidad de internet, independientes de la batería.
3. Construir contactos, SMS y chat persistentes.
4. Incorporar sincronización de presencia en tiempo real y después posición/movimiento compartido.
5. Añadir las pruebas de API con dos cuentas simultáneas y escenarios de desconexión/reconexión.

**Regla de avance:** cada función nueva debe conectar interfaz → API → validación del servidor → persistencia → actualización visible, y tener una prueba que cubra su comportamiento principal.
