# CUBA: SISTEMA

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
- Teléfono básico con encendido/apagado, batería persistente y carga en la vivienda inicial.
- Servicios compartidos de electricidad, señal móvil e internet por localidad; el clima deteriora la red, la inestabilidad reduce la velocidad de carga, los apagones la detienen y las antenas usan respaldo temporal.
- Presencia inicial de jugadores por localidad mediante señales periódicas.
- Contactos mutuos y mensajes privados persistentes, con estados enviado/entregado/leído y dependencia de red móvil.
- Billetera CUP con efectivo, cuenta bancaria y transferencias entre contactos.
- Cajeros iniciales en las 15 capitales provinciales y Nueva Gerona para depositar o retirar efectivo; operaciones persistentes, con saldo validado y claves de idempotencia.
- Inventario personal por pilas y entrega local de objetos entre contactos, con límites y protección contra duplicados.
- Catálogo de empresas públicas, solicitudes de empleo, aprobación administrativa, turnos, pagos de nómina y una empresa provincial de logística energética con entregas de combustible.
- Clima local simulado (tormenta, lluvia, calor, nubes y despejado) que afecta la demanda eléctrica, el tendido, las antenas y los enlaces de internet.
- Una central generadora por provincia, con capacidad en MW, estado de mantenimiento y reserva de combustible; la generación compartida se compara con la demanda agregada de sus localidades. La demanda también aumenta con negocios locales/digitales activos, jugadores conectados y tiendas públicas.
- Red eléctrica desglosada por localidad: subestación, alimentador y transformador con salud independiente; tormentas y sobrecargas desgastan esos activos.
- Operadores provinciales de telecomunicaciones, anillos troncales de fibra, nodos locales, estaciones de radio y rutas de fibra hasta las antenas.
- La falta de combustible reduce la capacidad de generación y puede provocar un apagón; la saturación estimada del proveedor se muestra junto a su capacidad.
- Los transportistas de combustible pueden recoger stock del depósito provincial y entregarlo a la central desde la capital, después de iniciar turno y completar el tiempo mínimo requerido.
- Calidad de internet por localidad: modo 5G/4G/3G/EDGE/OFF, latencia, velocidad estimada y respaldo de batería de antena; puede haber señal móvil sin acceso a internet si falla el enlace de retorno.
- Incidencias eléctricas y de telecomunicaciones que empleados cualificados pueden reparar; las mejoras profesionales aumentan su aportación. Las reparaciones eléctricas también recuperan equipos de distribución y mantenimiento de la central provincial. Los operarios también pueden realizar mantenimiento preventivo cuando no hay averías abiertas.
- Mercado local con inventario de tiendas compartido por localidad, pagos desde banco o efectivo y actualización transaccional del stock/inventario.
- Negocios privados con solicitud de licencia, revisión administrativa, equipo, caja separada, inventario empresarial, catálogo de productos y ventas locales a otros ciudadanos.
- Tiendas privadas publicadas en el mercado de la localidad; compradores pueden pagar en efectivo o banco y reciben los objetos en su inventario.
- Interfaz de Mercado accesible desde la navegación principal y desde la aplicación Mercado del teléfono.
- Aplicación web instalable (PWA) con caché de interfaz estática.

La mensajería directa, el banco/ATM, las entregas de inventario, las solicitudes de empleo, el mercado y la primera base de empresas privadas ya tienen operaciones conectadas. La siguiente rama añade ventas ordinarias simuladas como demanda agregada de la localidad: no se crean clientes NPC ni hay que atender una caja ficticia; el POS queda reservado para ventas directas entre jugadores reales. Los negocios podrán comprar al por mayor manualmente y desbloquear reposición automática mediante talentos de almacén. También se incorpora progresión laboral con experiencia y ramas de talentos por profesión. Esta implementación está en ramas de trabajo y no está todavía integrada en main ni verificada mediante CI.

## API

### Empleo
- `GET /api/jobs` — catálogo de empresas, vacantes, empleo actual, solicitudes y turno activo.
- `POST /api/jobs/apply` — solicitar una vacante: `{ "jobId": "operario-electrico", "message": "..." }`.
- `POST /api/jobs/shift/start` — comenzar turno en el centro de trabajo.
- `POST /api/jobs/shift/end` — cerrar turno y acreditar la nómina en el banco.
- `GET /api/jobs/tasks` — consultar incidencias abiertas y progreso de reparación de la localidad.
  Las brigadas eléctricas y de telecomunicaciones pueden iniciar turno en cualquier localidad; los transportistas siguen limitados al depósito de la capital provincial.
- `POST /api/jobs/tasks/:incidentId/work` — aportar trabajo desde un turno activo; el servidor valida oficio, ubicación y turno.
- `POST /api/jobs/maintenance` — realizar una acción de mantenimiento preventivo con un turno activo de operario eléctrico o técnico de telecomunicaciones; solo cuando no exista una avería abierta de esa especialidad en la localidad.
- `POST /api/jobs/fuel-delivery` — entregar de 1 a 24 horas de combustible a la central provincial; requiere empleo y turno de transportista, estancia en el depósito de la capital y clave de idempotencia.
- `POST /api/jobs/fuel-cargo/load` — cargar hasta 24 horas de combustible desde el terminal nacional de Matanzas al camión del transportista; requiere turno, ubicación en el terminal y clave de idempotencia.
- `POST /api/jobs/fuel-cargo/unload` — descargar la carga en el depósito de la capital provincial de destino; conserva la carga que no quepa en el depósito y requiere turno e idempotencia.
- `POST /api/admin/national-fuel/import` — simular una importación de 1 a 2400 horas al terminal nacional; protegido por `WORLD_ADMIN_TOKEN`.
- `POST /api/jobs/quit` — renunciar al empleo actual.
- `POST /api/admin/jobs/review` — aprobar/rechazar una solicitud, protegido por `WORLD_ADMIN_TOKEN`.


La regla provisional de trabajo es un minuto real por hora simulada, con un máximo de ocho horas remuneradas por turno. El pago se calcula desde el salario mensual de referencia y se acredita en CUP al banco del ciudadano.
### Salud y cuenta
- `GET /api/health` — estado del servidor.
- `POST /api/auth/register` — registro: `{ "email": "...", "password": "..." }`.
- `POST /api/auth/login` — inicio de sesión.
- `GET /api/auth/me` — cuenta y personaje de la sesión.
- `POST /api/auth/logout` — cierre de sesión.
- `PATCH /api/character` — cambio de nombre: `{ "displayName": "..." }`.

### Mundo y viajes
- `GET /api/world/summary` — resumen y presencia provincial.
- `GET /api/world/services` — clima, estado eléctrico, despacho de la central provincial, activos de distribución, operador, fibra, nodos locales, señal e internet.
- `GET /api/world/service-alerts` — incidencias compartidas y reparaciones recientes de la localidad actual.
- `GET /api/world/infrastructure-overview` — resumen de suministro eléctrico e internet para todas las provincias y localidades del país.
- `GET /api/world/fuel-logistics` — stock del terminal nacional, carga del camión, existencias del depósito provincial, reserva de la central, permisos contextuales de carga/descarga/abastecimiento e historial de entregas a centrales.
- `POST /api/admin/locality-services` — control administrativo de servicios (requiere `WORLD_ADMIN_TOKEN`).
- `POST /api/admin/locality-weather` — forzar clima de prueba (`clear`, `cloudy`, `rain`, `storm`, `heatwave`) durante 1-24 horas simuladas (4 por defecto), protegido por `WORLD_ADMIN_TOKEN`.
- `POST /api/admin/province-power/refuel` — añadir de 1 a 240 horas de reserva de combustible a la central provincial: `{ "provinceId": "la-habana", "fuelHours": 48 }`; protegido por `WORLD_ADMIN_TOKEN`.
- `POST /api/admin/province-fuel-depot/restock` — reponer entre 1 y 240 horas de combustible en el depósito provincial, sin superar su capacidad: `{ "provinceId": "la-habana", "fuelHours": 120 }`; protegido por `WORLD_ADMIN_TOKEN`.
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
- `POST /api/businesses/:businessId/expenses` — registrar un gasto desde la caja empresarial:
  `{ "amountCents": 300, "note": "Compra de suministros", "idempotencyKey": "gasto-unico-0001" }`.
- `DELETE /api/businesses/:businessId/members/:memberId` — retirar un empleado (solo el propietario; el titular no se puede retirar).

En esta primera versión solo el propietario puede invitar/retirar personal, aportar capital y registrar gastos. Los empleados todavía no tienen permisos operativos sobre la caja.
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

### Teléfono y presencia
- `GET /api/phone` — modelo, batería y aplicaciones disponibles.
- `POST /api/phone/power` — encender/apagar: `{ "poweredOn": true }`.
- `POST /api/phone/charging` — conectar/desconectar cargador: `{ "charging": true }`.
- `POST /api/presence/heartbeat` — señal de conexión del personaje.
- `GET /api/presence/stream` — canal Server-Sent Events autenticado que publica la lista de jugadores de la misma localidad aproximadamente cada cinco segundos; el cliente conserva el heartbeat HTTP como señal de sesión.
- `GET /api/presence/locality` — ciudadanos activos de la misma localidad.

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

`npm test` comprueba el catálogo territorial, viajes, batería, reglas del comercio automático y progresión/talentos profesionales. GitHub Actions añade comprobaciones de sintaxis de JavaScript, manifest PWA, typecheck y compilación cuando se ejecute en una integración autorizada.

## Estado y límites

Este es un prototipo local/de desarrollo, no un servidor público preparado para miles de jugadores.

La presencia se limita a la localidad: el cliente mantiene un heartbeat HTTP cada 15 segundos y recibe la lista de ciudadanos mediante Server-Sent Events (SSE) cada cinco segundos mientras el canal está abierto. Al perder internet, el canal se cierra y el navegador intenta reconectarlo; la consulta HTTP queda como respaldo. Esto no sincroniza todavía posiciones ni movimiento 3D en tiempo real. La mensajería y las notificaciones de lectura siguen usando solicitudes HTTP periódicas, no WebSockets. Las llamadas, SMS independientes y la formación avanzada continúan pendientes. Los turnos iniciales, la nómina, la experiencia profesional y la reparación de averías eléctricas/de telecomunicaciones por contribución de empleados se registran en el servidor. En la nueva rama, una simulación ambiental local degrada gradualmente la red eléctrica y la calidad de internet; el respaldo de las antenas permite que la conexión sobreviva temporalmente a un apagón. El mercado local permite compras persistentes con stock compartido por localidad y pagos desde banco o efectivo. La base de empresas privadas permite solicitudes, aprobación, invitaciones, aportes de capital, inventario y catálogo. En la rama de trabajo se añade demanda agregada para ventas automáticas sin crear clientes NPC ni exigir atención física de caja; los pedidos mayoristas pueden ser manuales o automáticos mediante talentos de almacén, y el POS queda reservado para ventas entre jugadores reales. SQLite se tendrá que migrar antes de desplegar varias instancias y se deberán añadir controles de producción, pruebas de carga y seguridad.

Consulta el [estado detallado de interfaces y sistemas](INTERFACES/ESTADO_ACTUAL.md) y el [plan maestro de 10 etapas](INTERFACES/PLAN_MAESTRO_10_ETAPAS.md).

- El tráfico del operador de internet se estima con negocios locales/digitales activos, jugadores conectados y tiendas públicas; su carga afecta la calidad y latencia de la red.
