# Cuba Drak

Prototipo web de un mundo social y económico multijugador inspirado en la Cuba contemporánea ficticia. El desarrollo prioriza interfaces funcionales y sistemas de servidor antes de ampliar el entorno 3D.

## Ejecutar localmente

Requisitos: Node.js 22 o superior y npm.

```bash
npm install
npm run dev
```

Abre `http://localhost:3000`.

## Comprobar y compilar

```bash
npm test
npm run typecheck
npm run build
npm start
```

La base SQLite local se crea en `data/cuba-sistema.sqlite`. Se puede cambiar mediante la variable de entorno `DATABASE_PATH`.

### Variables de entorno administrativas

Consulta `.env.example`. El servidor no carga ese archivo automáticamente: configura las variables en tu terminal o plataforma de despliegue.

Para activar las operaciones protegidas de administración, genera un secreto aleatorio y define `WORLD_ADMIN_TOKEN`. En PowerShell:
```powershell
$env:WORLD_ADMIN_TOKEN = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
npm run dev
```

No compartas ese valor ni lo guardes en el repositorio. Sin esa variable, las rutas administrativas permanecen desactivadas.

## Funciones conectadas actualmente

- Registro, inicio y cierre de sesión.
- Sesión persistente y personaje inicial.
- Cambio de nombre del personaje.
- Catálogo inicial de 16 territorios (15 provincias y la Isla de la Juventud).
- Selección de localidad y viajes con tiempo controlado por el servidor.
- Teléfono CD OS adaptable por modelo, con estilos de dispositivo, marca visible junto al reloj, pantalla de bloqueo y batería persistente.
- Catálogo Drak Market de teléfonos ficticios de gama básica, intermedia y premium; compra con CUP, propiedad persistente y cambio de modelo sin borrar los datos del ciudadano.
- Mercado de segunda mano entre jugadores con publicaciones, cancelación, pagos en efectivo o banco y transferencia atómica de la propiedad.
- Aplicaciones instalables y eliminables por modelo; las descargas reservan almacenamiento y tardan según la velocidad medida de Internet provincial.
- Aplicaciones telefónicas Llamadas y SMS separadas de TropiChat; llamadas entrantes/salientes, llamadas perdidas, historial y SMS con cola y entrega condicionada por cobertura y calidad provincial.
- Bandeja unificada del CD OS: avisos por apagones/restablecimientos, SMS recibidos, llamadas perdidas, ventas del negocio y recibos de compra; vista previa en bloqueo y escritorio del teléfono.
- TropiChat: aplicación de mensajes privados de texto conectada al chat existente.
- MiBarrio: red social de amistades sin fotos ni vídeos; permite enviar/aceptar solicitudes solo a contactos guardados y abrir conversaciones en TropiChat.
- Servicios compartidos de electricidad y red móvil por localidad; los apagones desconectan la carga.
- Presencia inicial de jugadores por localidad mediante señales periódicas.
- Consulta de ciudadanos cercanos por localidad: el servidor solo muestra personajes con señal reciente en la misma localidad, excluye al propio jugador, limita resultados y no revela correos ni datos de cuenta.
- Contactos mutuos y mensajes privados persistentes, con estados enviado/entregado/leído y dependencia de red móvil.
- Billetera CUP con efectivo, cuenta bancaria y transferencias entre contactos.
- Cajeros iniciales en las 15 capitales provinciales y Nueva Gerona para depositar o retirar efectivo; operaciones persistentes, con saldo validado y claves de idempotencia.
- Inventario personal por pilas y entrega local de objetos entre contactos, con límites y protección contra duplicados.
- Catálogo inicial de empresas públicas, solicitudes de empleo, aprobación administrativa, turnos y pagos de nómina.
- Incidencias eléctricas y de red móvil por localidad que empleados cualificados pueden reparar con aportaciones registradas durante turnos.
- Mercado local con inventario de tiendas compartido por localidad, pagos desde banco o efectivo y actualización transaccional del stock/inventario.
- Negocios privados con solicitud de licencia, revisión administrativa, equipo, caja separada, inventario empresarial, catálogo de productos y ventas locales a otros ciudadanos.
- Los negocios locales del sector producción ya pueden fabricar pan, materiales de reparación, kits de herramientas, ladrillos y muebles básicos mediante lotes temporizados: el servidor reserva harina, levadura, madera o acero al iniciar, y solo acredita el producto al terminar el proceso. Si el almacén de salida está lleno, el lote espera espacio sin perder su producción.
- Tiendas privadas publicadas en el mercado de la localidad; compradores pueden pagar en efectivo o banco y reciben los objetos en su inventario.
- Interfaz de Mercado accesible desde la navegación principal y desde la aplicación Mercado del teléfono.
- Aplicación web instalable (PWA) con caché de interfaz estática.

La mensajería directa de TropiChat, las llamadas/SMS del teléfono, el banco/ATM, las entregas de inventario, las solicitudes de empleo, el mercado y la primera base de empresas privadas ya tienen operaciones conectadas. El servidor procesa en segundo plano las colas de SMS y las entregas pendientes aunque los jugadores no tengan abierta la pantalla del teléfono; el destinatario no necesita estar conectado al juego, pero sí tener el teléfono encendido, batería y cobertura para recibirlos. Las llamadas mantienen señalización, timbrado e historial, y el servidor cierra llamadas activas cuando se pierde la presencia o la conectividad; todavía no transmiten audio real ni usan WebRTC. Las empresas permiten gestionar inventario y vender objetos predefinidos a ciudadanos de la misma localidad. Los negocios locales productivos también disponen de recetas de panadería, taller, ladrillera y carpintería; las materias primas se pueden comprar en comercios locales, los lotes las consumen al comenzar, avanzan con un ciclo autónomo del servidor y quedan en espera si no hay espacio para el producto terminado. El propietario y el encargado pueden depositar stock y publicar precios; el propietario, encargado y cajero pueden cobrar ventas desde el terminal POS a contactos locales. Cada empleado abre su propio turno de caja con un fondo inicial, registra ventas y cierra el turno declarando el efectivo contado. El servidor calcula efectivo esperado, ventas en efectivo, diferencia de arqueo y liquida el efectivo en la caja empresarial; los pagos bancarios se acreditan inmediatamente. El turno abierto impide que el empleado sea retirado o degradado a trabajador hasta cerrarlo. El cajero ve sus ventas recientes y los cinco últimos turnos con su arqueo persistente; el comprador recibe un recibo privado. Formación y ascensos continúan pendientes.

## Teléfono móvil y aplicaciones sociales

En el CD OS del juego hay dos aplicaciones con identidad propia:

- **TropiChat:** abre las conversaciones privadas ya guardadas por el servidor.
- **MiBarrio:** enseña las personas de la agenda para solicitar amistad, aceptar solicitudes entrantes y abrir un chat. Solo ofrece texto; no incluye carga de fotos, vídeos o archivos.

Las amistades se almacenan en SQLite mediante `player_social_friendships`. Añadir un contacto a la agenda y convertirlo en amigo son acciones separadas. Los bloqueos de comunicación se respetan en las solicitudes de amistad.

## Interfaz de videojuego y mapa 2D

En teléfonos, la interfaz adopta un estilo arcade-caribeño inspirado en la referencia visual aportada: colores vivos, cielo tropical, tarjetas claras, contornos oscuros, botones con relieve y navegación inferior. La pestaña «Más» reúne Transporte, Empleo, Mercado, Empresas, Economía y Perfil sin eliminar sus pantallas ni sus operaciones existentes. La pantalla de acceso y registro comparte la misma identidad. Esta capa es visual 2D; el entorno 3D jugable continúa como una fase independiente.


El centro de transporte y flotas está integrado en el menú principal. La URL antigua `/flotas.html` redirige a `/?screen=transport` para abrir esa sección después de iniciar sesión.

## Transporte y mantenimiento de flotas

Se incorporó una primera capa funcional de transporte conectada al catálogo real de provincias/localidades y al viaje persistente del personaje:

- `GET /api/transport` — consulta rutas activas, vehículos y órdenes de taller.
- `POST /api/transport/routes/:routeId/board` — inicia un viaje desde la localidad de salida; el servidor valida ubicación, vehículo operativo, combustible y turno laboral, y registra el trayecto en `player_travel`.
- `POST /api/admin/transport/routes` — crea una ruta entre localidades existentes.
- `POST /api/admin/fleet/vehicles` — registra autobús, minibús, camión, furgoneta o vehículo de servicio.
- `PATCH /api/admin/fleet/vehicles/:vehicleId` — asigna una ruta o actualiza combustible, condición y estado.
- `POST /api/admin/fleet/vehicles/:vehicleId/maintenance` — abre una orden de mantenimiento y retira el vehículo del servicio.
- `POST /api/admin/fleet/maintenance/:maintenanceId/complete` — cierra la orden y devuelve el vehículo al servicio con los niveles indicados.

Las rutas administrativas requieren `x-world-admin-token` y `WORLD_ADMIN_TOKEN`. La pantalla de consulta y embarque está disponible en `http://localhost:3000/flotas.html` después de iniciar sesión. La primera versión modela trayectos directos entre dos localidades; itinerarios con paradas intermedias, horarios dinámicos, conductores, cobro de tarifas y capacidad reservada quedan para la siguiente ampliación.

## Ejecutar en Windows

Haz doble clic en `INICIAR_CUBA_SISTEMA.bat` (el nombre del script se conserva por compatibilidad). El archivo comprueba Node.js 22+, intenta instalarlo si falta, instala las dependencias, compila TypeScript y arranca el servidor local. Después abre `http://localhost:3000`. Los datos se guardan en `data/cuba-sistema.sqlite`.

## API

### Empleo
- `GET /api/jobs` — catálogo de empresas, vacantes, empleo actual, solicitudes y turno activo.
- `POST /api/jobs/apply` — solicitar una vacante: `{ "jobId": "operario-electrico", "message": "..." }`.
- `POST /api/jobs/shift/start` — comenzar turno en el centro de trabajo.
- `POST /api/jobs/shift/end` — cerrar turno y acreditar la nómina en el banco.
- `GET /api/jobs/tasks` — consultar incidencias abiertas y progreso de reparación de la localidad.
- `POST /api/jobs/tasks/:incidentId/work` — aportar trabajo desde un turno activo; el servidor valida oficio, ubicación y turno.
- `POST /api/jobs/quit` — renunciar al empleo actual.
- `POST /api/admin/jobs/review` — aprobar/rechazar una solicitud, protegido por `WORLD_ADMIN_TOKEN`.


La regla provisional de trabajo es un minuto real por hora simulada, con un máximo de ocho horas remuneradas por turno. El pago se calcula desde el salario mensual de referencia y se acredita en CUP al banco del ciudadano.
### Salud y cuenta
- `GET /api/health` — estado del servidor.
- `GET /api/ready` — comprueba que SQLite responde y que existen las tablas esenciales para aceptar jugadores; devuelve HTTP 503 si falta algo.
- `POST /api/auth/register` — registro: `{ "email": "...", "password": "..." }`.
- `POST /api/auth/login` — inicio de sesión.
- `GET /api/auth/me` — cuenta y personaje de la sesión.
- `POST /api/auth/logout` — cierre de sesión.
- `PATCH /api/character` — cambio de nombre: `{ "displayName": "..." }`.

### Mundo y viajes
- `GET /api/world/summary` — resumen y presencia provincial.
- `GET /api/world/services` — electricidad y red móvil de la localidad actual.
- `POST /api/admin/locality-services` — control administrativo de servicios (requiere `WORLD_ADMIN_TOKEN`).
- `GET /api/world/provinces` — catálogo de provincias y localidades.
- `GET /api/world/location` — ubicación actual del personaje.
- `POST /api/travel` — iniciar viaje a un destino válido.
- `GET /api/travel` — estado y hora estimada de llegada.

### Inventario
- `GET /api/inventory` — objetos y cantidades del personaje.
- `POST /api/inventory/transfer` — entregar objetos a un contacto en la misma localidad:
  `{ "recipientId": "...", "itemId": "agua-embotellada", "quantity": 2, "idempotencyKey": "entrega-unica-0001" }`.
- `POST /api/admin/inventory/grant` — asignación administrativa de objetos, protegida por `WORLD_ADMIN_TOKEN`.

### Mercado local
- `GET /api/market` — tiendas, productos, stock compartido de la localidad y recibos recientes.
- `POST /api/market/purchase` — comprar desde banco o efectivo:
  `{ "itemId": "agua-embotellada", "quantity": 2, "paymentMethod": "bank", "idempotencyKey": "compra-unica-0001" }`.
  Para efectivo, `paymentMethod` se establece en `"cash"`.
- `POST /api/admin/market/restock` — reponer stock y opcionalmente ajustar el precio, protegido por `WORLD_ADMIN_TOKEN`.

### Negocios privados y tiendas ciudadanas
- `POST /api/businesses/:businessId/inventory/deposit` — mover objetos personales al inventario del negocio.
- `POST /api/businesses/:businessId/products` — publicar o actualizar el precio de un objeto disponible.
- `DELETE /api/businesses/:businessId/products/:itemId` — retirar un producto del mercado.
- `GET /api/business-market` — tiendas privadas y productos publicados en la localidad actual.
- `POST /api/business-market/purchase` — comprar a un negocio local pagando con banco o efectivo.
- `POST /api/businesses/:businessId/pos-sale` — cobrar desde el terminal POS como propietario, encargado o cajero: `{ "buyerCharacterId": "...", "itemId": "kit-herramientas", "quantity": 1, "paymentMethod": "cash", "idempotencyKey": "pos-venta-unica-0001" }`.
- `POST /api/businesses/:businessId/cash-shifts/open` — abrir turno individual de caja: `{ "openingCashCents": 500, "idempotencyKey": "apertura-caja-0001" }`. El fondo inicial se separa temporalmente de la caja empresarial.
- `POST /api/businesses/:businessId/cash-shifts/:shiftId/close` — cerrar y conciliar: `{ "closingCashCents": 5500 }`. Devuelve efectivo esperado, contado, diferencia y saldo empresarial actualizado.

### Empresas privadas
- `GET /api/businesses` — solicitudes, negocios activos, rol, invitaciones y caja empresarial.
- `POST /api/businesses/apply` — solicitar licencia: `{ "name": "Mi negocio", "type": "local", "sector": "commerce", "description": "..." }`.
- `POST /api/admin/businesses/review` — aprobar/rechazar una solicitud, protegido por `WORLD_ADMIN_TOKEN`.
- `POST /api/businesses/:businessId/invitations` — invitar a un contacto como `worker`, `cashier` o `manager`.
- `POST /api/business-invitations/:invitationId/respond` — aceptar/rechazar: `{ "decision": "accept" }`.
- `PATCH /api/businesses/:businessId/members/:memberId/role` — cambiar el rol de un empleado: `{ "role": "cashier" }`.
- `DELETE /api/businesses/:businessId/members/:memberId` — retirar un empleado (el propietario no se puede retirar).
- `POST /api/businesses/:businessId/capital` — aportar capital desde el banco personal:
  `{ "amountCents": 1500, "note": "Capital inicial", "idempotencyKey": "capital-unico-0001" }`.
- `GET /api/businesses/:businessId/operating-costs` — consultar la tarifa diaria y el historial de cargos pagados o pendientes.\n- `POST /api/businesses/:businessId/operating-costs` — configurar el costo diario: `{ "dailyCostCents": 25000 }`. El primer cobro se programa 24 horas después; enviar 0 desactiva el cobro automático.\n- `GET /api/businesses/:businessId/payroll` — consultar los pagos de nómina propios o de todo el negocio para el propietario.\n- `POST /api/businesses/:businessId/payroll` — liquidar un salario desde la caja empresarial: `{ "employeeId": "...", "amountCents": 250000, "period": "2026-12", "note": "Salario mensual", "idempotencyKey": "nomina-unica-0001" }`. El pago se acredita en la cuenta bancaria del empleado y se registra de forma atómica e idempotente.\n- `POST /api/businesses/:businessId/expenses` — registrar un gasto desde la caja empresarial:
  `{ "amountCents": 300, "note": "Compra de suministros", "idempotencyKey": "gasto-unico-0001" }`.
- `DELETE /api/businesses/:businessId/members/:memberId` — retirar un empleado (solo el propietario; el titular no se puede retirar).

En esta primera versión solo el propietario puede invitar o retirar personal, aportar capital y registrar gastos. Los propietarios, encargados y cajeros pueden operar su propio turno de caja y cobrar ventas; la gestión de personal y los gastos empresariales siguen reservados al propietario.
### Cajero automático
- `GET /api/atm` — disponibilidad del cajero en la localidad actual y requisitos de conexión.
- `POST /api/atm/operate` — depósito o retiro: `{ "operation": "deposit", "amountCents": 2000, "idempotencyKey": "atm-unico-0001" }`.
### Economía personal
- `GET /api/economy` — saldos y movimientos.
- `POST /api/economy/transfer` — transferencia a un contacto:
  `{ "recipientId": "...", "amountCents": 2500, "note": "Pago", "idempotencyKey": "clave-unica-0001" }`.
- `POST /api/admin/economy/grant` — asignación administrativa de saldo, protegida por `WORLD_ADMIN_TOKEN`.

### Contactos y mensajes
- `GET /api/contacts` — lista de contactos y mensajes no leídos.
- `POST /api/contacts` — agregar un ciudadano: `{ "targetCharacterId": "..." }`.
- `GET /api/messages/:contactId` — leer conversación y marcar mensajes entrantes como leídos.
- `POST /api/messages` — enviar mensaje: `{ "recipientId": "...", "text": "..." }`.

### Avisos personales
- `GET /api/notifications` — lista los avisos del ciudadano y el contador de no leídos.
- `POST /api/notifications/:notificationId/read` — marca un aviso propio como leído.
- `POST /api/notifications/read-all` — marca como leídos todos los avisos propios.
- Los cambios de electricidad y red móvil generan avisos persistentes a los ciudadanos de la localidad afectada, incluidos los que no estén conectados en ese momento.
- La bandeja actualiza el contador en el HUD y permite abrir y gestionar los avisos desde el menú Más.

### Boletín e incidencias locales
- `GET /api/world/events` — devuelve incidencias eléctricas y de red móvil abiertas y reparaciones resueltas durante los últimos siete días en la localidad actual.
- El inicio muestra el boletín local con estado, hora del último aviso y progreso de reparación registrado por los trabajadores.
- El contenido procede de `locality_service_incidents` y del estado actual de `locality_infrastructure`; no genera noticias ficticias.
- Se actualiza al entrar, al volver a la pestaña y mediante consulta periódica cada 15 segundos. Durante un viaje el boletín se pausa hasta la llegada.

### Teléfono y presencia
- `GET /api/phone` — modelo, batería y aplicaciones disponibles.
- `POST /api/phone/power` — encender/apagar: `{ "poweredOn": true }`.
- `POST /api/phone/charging` — conectar/desconectar cargador: `{ "charging": true }`.
- `POST /api/presence/heartbeat` — señal de conexión del personaje.
- `GET /api/presence/locality` — ciudadanos activos de la misma localidad.
- `POST /api/phone/sms` — enviar SMS independiente de TropiChat: `{ "recipientId": "...", "text": "...", "clientMessageId": "..." }`.
- `GET /api/phone/sms/:contactId` — consultar la conversación SMS y marcar los mensajes entregados como leídos.
- `GET /api/phone/communications` — estado de llamadas, historial, SMS no leídos y calidad móvil.
- `POST /api/phone/calls` — iniciar llamada a un contacto.
- `POST /api/phone/calls/:callId/respond` — aceptar o rechazar una llamada.
- `POST /api/phone/calls/:callId/end` — finalizar una llamada.

Las rutas protegidas requieren una sesión iniciada.

## Decisiones técnicas actuales

- TypeScript y Fastify.
- SQLite con WAL y claves foráneas para el prototipo local.
- Argon2id para contraseñas.
- Tokens de sesión aleatorios; la base de datos conserva su hash, no el token.
- Cookie HttpOnly, SameSite=Lax y Secure en producción.
- Ubicación, viaje, batería y presencia se validan en el servidor.
- Los datos de API no se sirven desde la caché del service worker.

## Pruebas automáticas

`npm test` comprueba el catálogo de territorios, identificadores, búsqueda de localidades, tiempos de viaje y reglas de batería. GitHub Actions añade comprobaciones de sintaxis de JavaScript, manifest PWA, typecheck y compilación.

## Estado y límites

Este es un prototipo local/de desarrollo, no un servidor público preparado para miles de jugadores.

La presencia actual se obtiene mediante heartbeats HTTP y se limita a la localidad; todavía no sincroniza posiciones ni movimiento 3D en tiempo real. TropiChat y la actualización de pantallas usan consultas HTTP periódicas, no WebSockets. Los SMS independientes tienen cola persistente y un ciclo de servidor cada tres segundos; el envío se pausa por falta de cobertura, batería, teléfono apagado o viaje, y la entrega al destinatario no requiere que esté conectado al juego si su teléfono permanece operativo y con señal. La bandeja del CD OS incluye avisos de servicios, SMS, llamadas perdidas y ventas/compras de negocios, pero aún no hay notificaciones push nativas cuando el juego está cerrado. Las llamadas solo tienen señalización e historial: no transmiten audio ni usan WebRTC. Formación y ascensos siguen pendientes. El empleo público ya registra turnos, nómina y contribuciones para reparar averías. El mercado local comparte stock por localidad y admite pagos con banco o efectivo; la reposición sigue siendo administrativa y faltan proveedores NPC. Las empresas privadas ya gestionan licencias, equipo, capital, gastos, inventario, catálogo, ventas POS y turnos de caja con conciliación; la nómina privada ya admite liquidación manual e idempotente desde la caja a la cuenta bancaria del empleado; faltan contratos salariales y automatización de nómina; los costos operativos diarios ya pueden programarse y cobrarse automáticamente, con registro de impagos. Siguen pendientes proveedores, pedidos mayoristas, impuestos, sucursales y permisos granulares. Los cajeros están en las capitales provinciales y Nueva Gerona; faltan municipios secundarios, límites diarios/horarios, comisiones y tarjetas físicas. Los comercios admiten pagos en banco y efectivo. La carga funciona por ahora en la residencia inicial de Centro Habana; el apagón desconecta ese cargador. SQLite debe migrarse antes de desplegar varias instancias y aún faltan controles de producción, pruebas de carga y seguridad.

Consulta el [estado detallado de interfaces y sistemas](INTERFACES/ESTADO_ACTUAL.md) y el [plan maestro de 10 etapas](INTERFACES/PLAN_MAESTRO_10_ETAPAS.md).


## Identidad del proyecto
El nombre público del videojuego es **Cuba Drak**. El identificador histórico del repositorio, de la base SQLite y de algunos scripts sigue siendo `CUBA-SISTEMA` / `cuba-sistema` por compatibilidad técnica; no representa el nombre mostrado a los jugadores.

El boletín local de Cuba Drak ya consume las incidencias compartidas del servidor y refleja el paso de avería activa a servicio restablecido. Las notificaciones push del sistema operativo y un periódico nacional con acontecimientos de todas las provincias siguen pendientes.

Los avisos del servidor se guardan por personaje en SQLite. La bandeja combina incidencias de electricidad/red móvil, SMS recibidos, llamadas perdidas y actividad de negocios; el CD OS muestra una vista previa en el bloqueo y el escritorio mientras el cliente del juego está conectado. Todavía no son notificaciones push del sistema operativo y no llegan cuando la aplicación está completamente cerrada.


## Electricidad nacional, Internet y empresas estatales

El estado de los servicios públicos forma parte de la simulación compartida del país. No se trata de tarjetas decorativas: sus indicadores se conectan a operaciones del mercado, el transporte, el empleo y la mensajería.

- La red eléctrica dispone de un modelo de despacho provincial con tres modos: control manual, cortes rotativos por tiempo y despacho administrado por generación disponible.
- Los circuitos locales pueden tener código, prioridad de suministro, demanda simulada, respaldo, desfase de rotación y habilitación individual.
- Las unidades generadoras tienen tipo, capacidad simulada, disponibilidad, combustible, condición y estado operativo. El servidor calcula la potencia disponible de las unidades y la reparte entre circuitos por prioridad.
- Los cortes rotativos se recalculan cada 30 segundos aunque no haya ciudadanos conectados; además, se actualizan al consultar servicios o al enviar el heartbeat del jugador. Tras reiniciar el servidor se recupera la fase a partir de la hora persistida del ciclo.
- Las variaciones de corriente detienen cargadores domésticos, generan incidencias y avisos, y actualizan la capacidad operativa de las empresas públicas de la localidad.
- El mercado público limita compras cuando la empresa estatal de comercio funciona con capacidad reducida y se paraliza si su capacidad simulada cae por debajo del umbral operativo.
- El transporte provincial añade demora y consumo de combustible cuando la capacidad operativa está degradada; deja de aceptar pasajeros cuando la empresa estatal está paralizada.
- Las reparaciones de los servicios estatales tampoco tienen un esfuerzo fijo: el servidor calcula entre 3 y 5 puntos según la capacidad de la empresa eléctrica o de telecomunicaciones que atiende la incidencia.
- La aplicación Servicios muestra el circuito local, la generación configurada, la demanda, los eventos, el estado de las unidades generadoras y la capacidad de las empresas públicas.
- La cobertura efectiva se calcula por localidad con empleados contratados, jugadores con turno activo y guardias NPC programadas de día/noche.
- El control administrativo de personal funciona como tope máximo de cobertura; las guardias NPC son una abstracción automática en segundo plano, no personajes visibles ni rutinas 3D.
- Los porcentajes de combustible y repuestos siguen siendo controles de simulación, no almacenes consumibles.
- Cambiar los recursos recalcula la capacidad operativa de la empresa y sus restricciones. Sin personal, la empresa se detiene; sin combustible, el transporte no puede sacar vehículos; el mal estado de equipos y la falta de repuestos limitan los servicios técnicos.
- La pantalla Servicios incluye un formulario administrativo para ajustar esos cuatro niveles por empresa/localidad y un historial persistente de cambios. Son parámetros de simulación, no inventarios reales medidos.

### Datos reales y simulación: límites explícitos

- Las velocidades por provincia usan observaciones agregadas de pruebas de usuarios en una ventana publicada de 168 horas. No son una medición continua de cada barrio ni una garantía de velocidad en cada teléfono. Fuente: Cuba Internet Monitor / CubaPK.
- El servidor vuelve a consultar la página de mediciones provinciales cada seis horas, extrae descarga, subida, latencia y tamaño de muestra de las 16 provincias y actualiza solo registros válidos que coincidan con el catálogo del juego. Si la página no responde o la estructura cambia, conserva los últimos datos guardados.
- La fuente no publica una hora exacta por prueba; la hora de importación se guarda separada y no se presenta como hora de medición.
- La empresa pública de telecomunicaciones tiene una capacidad operativa vinculada a la electricidad y la calidad de red. Una operación debilitada añade congestión al cálculo local; la reparación de averías eléctricas o de Internet necesita entre 3 y 5 puntos de trabajo según el estado operativo de la empresa responsable.
- La pantalla incluye una lectura nacional dinámica del Índice de Apertura de Internet, descarga y latencia obtenida desde CubaPK cuando el origen está disponible. El último valor válido se guarda en SQLite, sobrevive a los reinicios y se reutiliza si el origen no responde.
- Los partes diarios nacionales de la Unión Eléctrica se importan desde El Alambique y conservan sus cifras en MW: generación disponible, demanda, déficit y afectación prevista.
- También se importan los partes de cada empresa eléctrica provincial desde El Alambique. El panel presenta el historial de la provincia del ciudadano y no compara ni suma provincias, porque las horas de reporte y metodologías no son idénticas. Pinar del Río y Guantánamo no tienen filas públicas en ese conjunto.
- Un ciclo del servidor revisa fuentes eléctricas y de telecomunicaciones cada cinco minutos aunque no haya jugadores conectados. Los importadores aplican sus propios intervalos: una hora para partes eléctricos, seis horas para el ranking de velocidad por provincia y cinco minutos para el índice nacional de Internet. Si falla una fuente se conservan los últimos datos válidos.
- Los datos nacionales y provinciales son observaciones o previsiones publicadas, no la asignación exacta de energía a cada circuito. Los parámetros locales en kW, calendarios y repartos por prioridad son reglas de simulación que configura la administración; no deben confundirse con telemetría real de centrales o circuitos cubanos.

### Administración de la red eléctrica

Las operaciones administrativas requieren `WORLD_ADMIN_TOKEN` y el encabezado `x-world-admin-token`:

- `GET /api/admin/power-grid/state?provinceId=la-habana` — consultar despacho, circuitos y unidades generadoras de una provincia.
- `POST /api/admin/power-grid/province` — configurar modo provincial, generación disponible y demanda de simulación, duración del ciclo y tramo de corte.
- `POST /api/admin/power-grid/circuit` — crear o actualizar el circuito de una localidad, su prioridad, demanda, respaldo y calendario.
- `POST /api/admin/power-grid/generation-unit` — registrar o actualizar una unidad generadora, su capacidad, combustible, condición y estado.
- `POST /api/admin/public-enterprises/resources` — ajustar cobertura de personal, combustible, repuestos y condición técnica de una empresa pública en una localidad. El cambio queda registrado y recalcula la capacidad.
- `GET /api/world/power` — consultar estado del circuito y reportes reales nacionales/provinciales.
- `GET /api/world/telecom` — consultar observaciones provinciales y el índice nacional de Internet.

La pantalla de Servicios incluye controles de administración protegidos. La clave se mantiene solo en la memoria de la página y no se guarda en el repositorio ni en el almacenamiento persistente del navegador.

### Mi Vivienda

La aplicación **Mi Vivienda** guarda el domicilio principal del personaje, barrio, calle, número, edificio, apartamento y tipo de vivienda. La pantalla muestra el estado de electricidad, conectividad, cargador doméstico y conexión de agua, así como el historial de cambios de residencia.

- `GET /api/housing` — consultar dirección, servicios del domicilio, cargador y últimos movimientos.
- `PATCH /api/housing/residence` — actualizar la dirección; cambiar de localidad exige confirmar la mudanza después de llegar al destino.

La residencia determina dónde funciona el cargador doméstico. Todavía faltan contratos de alquiler y propiedad, compra de casas, pagos de renta, contadores de consumo, facturas de agua y electricidad, y gestión de averías dentro de edificios.


### Empresas estatales: plantilla NPC e inventarios
- Las guardias tienen un roster persistente con nombres y oficios por empresa, provincia, localidad y turno. Es una simulación de backend, no avatares 3D.
- Combustible y repuestos tienen existencias simuladas en litros y piezas, capacidades de almacén y libro idempotente de movimientos.
- Los controles administrativos ajustan las cantidades; la salida de vehículos consume litros de la reserva.
- La reposición explícita usa `POST /api/admin/public-enterprises/stock`, protegida por `WORLD_ADMIN_TOKEN`.
- La distribución automática se activa al bajar un almacén al 55% de su capacidad; busca excedentes sin reducir el almacén proveedor por debajo de su reserva del 70% y repone hasta el 60%, con lotes máximos por recurso.
- El servidor no inventa combustible ni piezas: descuenta el lote del almacén de origen al salir y lo acredita al destino cuando llega. Si el almacén de destino no tiene espacio, el camión queda en estado `arrived` hasta que pueda descargar.
- Los envíos automáticos requieren un camión o furgón de la flota, un conductor NPC de turno y una asignación de almacén. Se registran posición actual, capacidad de carga, combustible y condición del vehículo.
- `POST /api/admin/fleet/vehicles` permite registrar el vehículo; luego `POST /api/admin/public-enterprises/supply-vehicles` lo asigna a una provincia/localidad con su capacidad abstracta de carga.
- `GET /api/admin/public-enterprises/supply-vehicles` consulta la flota y su disponibilidad; `GET /api/admin/public-enterprises/supply-deliveries` muestra origen, destino, conductor, vehículo, carga, estado y llegada.
- El tiempo de ruta se modifica por la capacidad operativa de transporte y la condición del camión. Cada viaje consume combustible del vehículo y reduce gradualmente su condición; la estimación no representa tráfico ni GPS reales.
- En Servicios, el administrador puede registrar camiones/furgones y consultar vehículos asignados y entregas dirigidas al almacén seleccionado.


El panel administrativo de servicios incluye reposición por cantidad para combustible y repuestos. Las fichas de empresas muestran cantidades/capacidades del almacén y los nombres/oficios de la guardia NPC actualmente activa.


### Mantenimiento de empresas estatales
- Cada avería abierta de electricidad o red móvil genera una orden técnica asociada a la empresa estatal y al oficio correspondiente.
- El panel Empleo expone las órdenes preventivas creadas por administración; solo el empleado de la empresa/oficio, en su localidad y con turno activo, puede aportar.
- Cada aportación consume combustible y repuestos del almacén simulado y deja un movimiento idempotente. Un turno no se puede reutilizar para aportar dos veces.
- Las brigadas NPC se despachan por empresa y localidad, priorizan emergencias y reparten sus trabajadores según el turno activo y la capacidad operativa de la empresa.
- Las asignaciones de NPC quedan guardadas en SQLite: pasan de `en_route` a `on_site` al alcanzar la hora estimada de llegada. El trabajo no comienza antes de esa llegada.
- Una brigada en el lugar aporta como máximo un punto de trabajo por minuto y consume combustible y repuestos solo cuando el punto queda acreditado. Si faltan recursos, permanece detenida en la orden; al cerrarse la avería o cambiar el turno, libera al trabajador.
- La llegada es una estimación de ritmo de juego por capacidad operativa y no una medición geográfica real.
- Al completar una orden preventiva, la condición de los equipos aumenta cinco puntos (máximo 100). Las reparaciones de averías continúan restableciendo el servicio compartido.
- API administrativa: `POST /api/admin/public-enterprises/maintenance-orders`; el trabajador usa `POST /api/jobs/maintenance-orders/:orderId/work`. La consulta de Empleo expone estado de la brigada, trabajador asignado y llegada estimada.

El panel administrativo de Servicios permite crear órdenes preventivas asignadas al oficio y empresa pública seleccionados, definiendo prioridad, trabajo necesario y consumo de combustible/repuestos por aportación.
