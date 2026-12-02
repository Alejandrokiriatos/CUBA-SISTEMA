# Estado actual del desarrollo de interfaces

**Fecha:** 2 de diciembre de 2026  
**Rama de esta entrega:** `feature/environmental-utility-simulation`  
**Proyecto:** CUBA: SISTEMA

Este documento separa lo que ya está conectado al servidor de lo que solo tiene una pantalla de presentación. Ninguna etapa se considera terminada hasta superar sus pruebas funcionales y de uso.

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
- Navegador por regiones (Occidente, Centro y Oriente) y tarjetas de provincia.
- Selector de localidades alimentado por la API.
- Ubicación del personaje persistente.
- Viajes guardados en el servidor.
- Duración de prueba: 15 segundos dentro de una provincia y 60 segundos entre provincias.
- Barra de progreso y confirmación de llegada en la interfaz.
- La presencia local se pausa durante el viaje y se registra de nuevo al llegar.

**Pendiente:** mapa geográfico visual validado, completar y auditar destinos municipales, puntos de interés, rutas, tarifas, cancelación y pruebas de concurrencia de viajes.

### Teléfono virtual — etapa 3, parcial
- Interfaz de dispositivo con pantalla de bloqueo, hora, pantalla de inicio y navegación entre aplicaciones.
- Estado de encendido persistente en servidor.
- Modelo básico inicial.
- Aplicación Ajustes con control de encendido/apagado.
- Aplicaciones de llamadas, contactos y SMS visibles como módulos en preparación, sin simular que ya envían comunicaciones.
- Batería persistente y controlada por el servidor.
- Cargador doméstico inicial disponible en la vivienda de Centro Habana.
- Carga provisional: +5 puntos porcentuales por minuto con el teléfono apagado y +3 con el teléfono encendido.
- La carga se desconecta al salir de la vivienda, iniciar un viaje, producirse un apagón o alcanzar el 100 %.

**Pendiente:** puntos públicos de carga, respaldo energético, compra/cambio de dispositivo, catálogo de modelos y fabricantes ficticios, instalación de aplicaciones y funcionamiento real de llamadas, contactos y mensajes.

### Electricidad y red móvil — etapa 4, parcial
- Estado persistente de electricidad y red móvil por localidad.
- Una central generadora provincial comparte capacidad y reserva de combustible entre las localidades conectadas.
- Cada localidad tiene subestación, alimentador y transformador propios; su desgaste se calcula por tormentas y demanda.
- El proveedor provincial de telecomunicaciones gestiona un anillo troncal de fibra, nodos de acceso, rutas locales y estaciones de radio.
- La API consulta generación, demanda, combustible, salud de distribución, proveedor, fibra y respaldo de antena.
- Herramientas administrativas protegidas para simular clima, servicios y reposición de combustible.
- Un apagón detiene la carga doméstica y consume la batería de respaldo de las antenas.
- La señal del teléfono distingue conexión con el servidor, señal móvil e internet de datos.

La ruta administrativa `POST /api/admin/locality-services` solo se habilita cuando se define `WORLD_ADMIN_TOKEN` en el entorno del servidor. Exige ese valor en la cabecera `x-world-admin-token`; no se expone el control a cuentas normales.

**Pendiente:** reposición de existencias en los depósitos provinciales mediante contratos y proveedores, varias plantas por provincia, rutas eléctricas entre provincias, tarifas de suministro y control de tráfico por paquetes. El transporte desde el depósito provincial hasta la central ya puede realizarse mediante el empleo de transportista de combustible.

### Presencia de jugadores — sistema inicial del servidor
- El cliente autenticado envía una señal de presencia HTTP cada 15 segundos.
- El servidor publica los ciudadanos de la localidad por Server-Sent Events (SSE), con actualizaciones aproximadamente cada cinco segundos.
- Una presencia se considera activa durante 45 segundos desde su última señal.
- El servidor determina la provincia y localidad desde el personaje; el cliente no puede declarar la ubicación de otro jugador.
- La interfaz muestra hasta 30 ciudadanos conectados en la misma localidad y el número total registrado.
- El servidor elimina registros muy antiguos y retira la presencia cuando se cierra la última sesión de una cuenta.
- La salida de una localidad durante un viaje se gestiona desde el servidor.

**Importante:** la lista de presencia ya llega por SSE en vivo y el heartbeat HTTP conserva el estado de sesión. Esto todavía no es sincronización espacial en tiempo real: no hay posiciones 3D, movimiento compartido, proximidad por coordenadas ni replicación de entidades.

### Aplicación web instalable
- Manifest, icono SVG y opción de instalación cuando el navegador ofrece el evento de instalación.
- Service worker que mantiene en caché la interfaz estática.
- Las rutas `/api/` nunca se leen desde caché: los datos del juego siempre deben venir del servidor.
- El modo sin conexión permite cargar la carcasa visual, pero no iniciar sesión ni jugar sin backend.

## Interfaz disponible

La aplicación tiene:
- Acceso y creación de cuenta.
- Panel de inicio con ubicación, dispositivo, servidor, electricidad y red móvil.
- Navegación principal: Inicio, Teléfono, Chat, Mapa, Mercado, Empleo, Empresas, Economía y Perfil.
- Teléfono virtual con bloqueo, inicio, Ajustes, batería, cargador y accesos a comunicaciones, tienda, empleo y empresa.
- Explorador de regiones/provincias, selección de localidades y estado del viaje.
- Panel de presencia de ciudadanos por localidad.
- Mercado local con búsqueda, filtros por tienda, existencias compartidas y recibos.
- Panel de empleo con vacantes, solicitudes, turnos y tareas de reparación.
- Empresas privadas con solicitudes de licencia, invitaciones de personal, caja empresarial y aportes de capital.
- Economía con saldos, cajero automático, transferencias, inventario y entregas de objetos.
- Perfil con cambio de nombre y cierre de sesión.

Chat, mercado, empleo, empresas, banco e inventario ya tienen operaciones conectadas al servidor, aunque cada módulo sigue siendo parcial.

### Mensajería directa — etapa 5, parcial
- Agenda de contactos persistente entre cuentas.
- Agregar un ciudadano desde la lista de jugadores de la misma localidad.
- La relación se refleja en ambas agendas.
- Conversaciones privadas persistentes en el servidor.
- Mensajes de hasta 500 caracteres.
- Indicadores de enviado, entregado y leído.
- El cliente actualiza la conversación periódicamente mientras está abierta.
- El envío requiere red móvil disponible en la localidad del remitente.
- La lectura requiere red disponible en la localidad del destinatario.
- Si el destinatario no está conectado o no tiene red, el mensaje se conserva como enviado y puede recuperarse cuando vuelva a conectarse.
- Los iconos Contactos y Mensajes dentro del teléfono abren el módulo de comunicaciones.

**Límites actuales:** no hay llamadas reales, SMS independientes, conversaciones grupales, notificaciones push ni WebSocket. La actualización del chat utiliza solicitudes HTTP periódicas; todavía no es mensajería en tiempo real de baja latencia. La adición de contactos es inmediata y no tiene aún un flujo de invitación/aceptación.

### Billetera y banco — etapa 6, parcial
- Billetera persistente por personaje, con saldos separados de efectivo y banco.
- Moneda del prototipo: CUP; importes guardados como centavos enteros.
- Consulta de saldo y últimos 30 movimientos.
- Transferencias bancarias entre ciudadanos de la agenda.
- Descuento y abono ejecutados dentro de una transacción de base de datos.
- Clave de idempotencia para evitar que un reintento normal vuelva a cobrar la misma transferencia.
- Validación de saldo, importe, destinatario, teléfono encendido y red móvil.
- Límite inicial de seis transferencias por minuto.
- Asignación administrativa de saldo protegida mediante `WORLD_ADMIN_TOKEN`.
- El teléfono tiene una aplicación Banco y el panel Economía tiene acceso desde la navegación principal.
- Efectivo y saldo bancario se mantienen separados; los movimientos del cajero aparecen en el historial.

### Cajero automático — etapa 6, parcial
- Red inicial de cajeros con un punto en cada capital provincial y otro en Nueva Gerona (16 ubicaciones).
- Consulta de disponibilidad en la localidad actual.
- Depósito de efectivo al banco y retiro del banco a efectivo.
- Requisitos: estar en la localidad del cajero, teléfono encendido, batería y red móvil disponible.
- El servidor valida saldo suficiente, importe mínimo/máximo y ubicación; no permite operar durante viajes.
- Operaciones atómicas con claves de idempotencia, para que los reintentos no dupliquen el cambio de saldos.
- Historial de depósitos y retiros integrado en los movimientos de la billetera.

**Pendiente:** extender los cajeros a municipios secundarios, añadir límites diarios/horarios, comisiones configurables, tarjetas físicas y pagos presenciales en comercios.

### Inventario personal — etapa 6, parcial
- Catálogo inicial de objetos: consumibles, herramientas, materiales y documentos.
- Pilas por personaje guardadas en el servidor.
- Interfaz con búsqueda, filtros por categoría, cantidades y descripciones.
- Entrega de objetos a ciudadanos de la agenda cuando ambos están en la misma localidad y fuera de viaje.
- Documentos personales no transferibles.
- El servidor impide entregar más objetos de los que posee el remitente o superar el límite de la pila del destinatario.
- Las entregas se registran en un historial interno y usan claves de idempotencia para evitar duplicaciones por reintentos.
- Asignación administrativa de objetos protegida mediante `WORLD_ADMIN_TOKEN`.

**Pendiente:** uso real de consumibles, equipamiento de herramientas, almacenamiento/cajas, ventas de jugadores y compras de NPC. El saldo y los objetos iniciales todavía pueden asignarse mediante herramientas administrativas; los salarios de empleo ya acreditan saldo mediante la nómina.

### Reclutamiento y empleo público — etapa 7, parcial
- Catálogo inicial de cinco empresas públicas ficticias: electricidad, telecomunicaciones, comercio/abastecimiento, transporte y logística energética.
- Una vacante inicial por empresa, con salario mensual de referencia, horario, descripción y requisitos.
- Solicitud de empleo persistente por personaje.
- Una solicitud pendiente como máximo por ciudadano y un solo empleo activo.
- Revisión administrativa protegida por `WORLD_ADMIN_TOKEN`: aprobar o rechazar solicitudes.
- Aprobación crea la relación laboral activa; rechazo queda en el historial.
- Renuncia voluntaria desde la interfaz; no se permite renunciar ni viajar con un turno activo.
- Turnos persistentes iniciados y finalizados desde la interfaz.
- El centro de trabajo inicial está en Centro Habana y el servidor comprueba la ubicación antes de iniciar el turno.
- Regla de prueba: un minuto real equivale a una hora de trabajo; se pagan hasta ocho horas por turno.
- La nómina se calcula desde el salario mensual de referencia (160 horas/mes) y se acredita en el banco mediante una transacción registrada.
- El servidor impide duplicar un pago al intentar finalizar el mismo turno dos veces.
- La interfaz muestra situación laboral, vacantes, plazas, solicitudes, estado del turno y confirmación de nómina.
- Acceso a Empleo desde el menú principal, accesos rápidos y aplicación del teléfono.
- Las averías de electricidad o red móvil generan incidencias compartidas por localidad.
- Un operario eléctrico puede reparar incidencias eléctricas y un técnico de telecomunicaciones puede reparar incidencias de red móvil.
- Cada turno de al menos un minuto permite aportar trabajo; los talentos de reparación pueden aumentar los puntos aportados por turno.
- Al alcanzar tres aportaciones de trabajadores, el servidor cierra la incidencia y restablece el servicio para todos los jugadores de esa localidad.
- La interfaz muestra averías abiertas, progreso comunitario, disponibilidad del trabajador y resultado de la reparación.

**Pendiente:** tareas laborales con variedad de objetivos, formación/certificados, ascensos, turnos de NPC y efectos del trabajo sobre comercios y transporte. La duración acelerada, los tres puntos de reparación y el salario mensual son reglas provisionales del prototipo y deberán balancearse.

### Mercado local y abastecimiento — etapa 8, parcial
- Catálogo inicial de tiendas de barrio, farmacia comunitaria y ferretería.
- Productos disponibles: agua, pan, botiquín, kit de herramientas y material de reparación.
- Existencias iniciales guardadas por provincia y localidad; todos los ciudadanos de la misma localidad consultan el mismo stock.
- Precios por unidad expresados en centavos CUP y guardados junto al stock local.
- Búsqueda de productos, filtro por tienda, cantidades disponibles y recibos recientes.
- Compra con efectivo o saldo bancario mediante selector de pago en el mercado.
- El servidor verifica que el jugador no esté viajando, que tenga el teléfono encendido, batería y red móvil.
- Las compras en efectivo se descuentan del efectivo disponible; las compras bancarias se descuentan de la cuenta bancaria.
- Los recibos indican el método de pago y la cabecera del mercado muestra los dos saldos actuales.
- En una sola transacción el servidor descuenta el saldo, reduce el stock y añade los objetos al inventario.
- Claves de idempotencia para evitar cobros o entregas duplicadas al repetir una compra.
- Límite inicial de diez compras por minuto y validación de pila disponible del inventario.
- Reposición de existencias y ajuste de precios mediante una ruta administrativa protegida por `WORLD_ADMIN_TOKEN`.

**Pendiente:** proveedores y almacenes centrales, reposición automática, entregas entre localidades, ventas de jugadores y negocios privados que administren tiendas. Las existencias iniciales y los precios actuales son datos de prototipo, todavía no simulan una cadena de abastecimiento nacional.

### Negocios privados — etapa 9, primera base parcial
- Formulario para solicitar una licencia de negocio digital o local.
- Sectores iniciales: comercio, servicios y producción.
- Solicitud vinculada al personaje y a su provincia/localidad actual.
- Nombre único de negocio y una solicitud pendiente como máximo por ciudadano.
- Revisión administrativa protegida por `WORLD_ADMIN_TOKEN`: aprobar o rechazar.
- La aprobación crea la empresa, asigna al solicitante como propietario y abre una caja empresarial separada de su billetera personal.
- El propietario puede invitar ciudadanos de su agenda como trabajadores, cajeros o encargados.
- Las invitaciones quedan pendientes hasta que el ciudadano las acepte o rechace.
- El propietario puede cambiar el rol de los integrantes y retirar del equipo a cualquier miembro que no sea el titular.
- La interfaz muestra invitaciones recibidas, miembros, selector de rol y acciones para gestionar el equipo.
- El propietario puede aportar capital desde su saldo bancario a la caja empresarial.
- El propietario puede registrar gastos contra el saldo de la caja, con motivo y validación de fondos.
- El propietario puede retirar del equipo a trabajadores, cajeros o encargados; el titular no puede retirarse a sí mismo ni puede ser retirado.
- Los aportes y gastos se registran en un libro de movimientos empresarial y usan idempotencia para evitar dobles cargos.
- Las comprobaciones de permisos y fondos se ejecutan en el servidor; un empleado no puede invitar personal ni aportar capital en nombre del propietario.
- Inventario empresarial separado del inventario personal, con depósito de objetos desde el inventario del propietario o encargado.
- Catálogo comercial de productos basado en objetos existentes, con precio en CUP y opción de publicar o retirar del mercado.
- Los negocios locales aparecen en la sección “Negocios de ciudadanos” del mercado de su localidad.
- Los compradores pueden pagar en efectivo o por banco desde el mercado o mediante el terminal de caja de la empresa.
- El propietario, encargado o cajero puede cobrar a un contacto que esté en la misma localidad; el servidor comprueba rol, relación, bloqueos, teléfono, red móvil, ubicación, saldo y existencias.
- La venta reduce el stock empresarial, entrega el objeto al inventario del comprador y acredita la caja de la empresa en una transacción atómica.
- Cada venta queda en el libro de movimientos empresarial y usa idempotencia para evitar cobros o entregas duplicados.
- El terminal POS muestra el importe total antes de cobrar y permite seleccionar cliente, producto, cantidad y método de pago.
- El cajero puede consultar sus propias ventas recientes; el propietario ve el libro completo de la empresa.
- Los compradores reciben recibos privados de sus compras en negocios ciudadanos, separados de las compras a tiendas comunitarias.
- Los integrantes de una empresa no pueden comprar existencias de su propio negocio.
- Propietario y encargado pueden administrar el stock y el catálogo; el cajero puede procesar ventas desde el POS y el trabajador no puede modificar inventario ni cobrar ventas.

**Límites actuales:** el catálogo solo admite objetos predefinidos del juego; no hay creación libre de artículos, proveedores NPC, compras mayoristas, pedidos, entregas, impuestos, comisiones, sucursales ni caja diaria. El POS no tiene aún arqueo de caja, cierre de turno, comprobante fiscal ni historial de ventas filtrable por empleado; el trabajador no puede cobrar y los permisos manager/cashier siguen acotados.

## Pruebas y verificación

El flujo de CI de GitHub ejecuta:
1. Pruebas unitarias de catálogo geográfico, búsqueda de localidades, duración de viaje y reglas de batería/carga.
2. Prueba de integración con varias cuentas: presencia, viajes, batería/carga, apagones, contactos, mensajes, bloqueos/reportes, saldos, transferencias, inventario, entregas locales, empleo y ciclo de negocios privados.
3. Prueba de tiendas privadas: depósito idempotente de stock, publicación/retirada de productos, compras con banco y efectivo, bloqueo de auto-compra de empleados, saldo/caja, stock y entrega al inventario.
4. Prueba del mercado público: compras comunitarias, idempotencia, reposición protegida y cajeros (depósitos/retiros y fallos de saldo/conectividad).
5. Comprobación de sintaxis de `public/app.js` y `public/sw.js`.
6. Lectura del manifest como JSON válido.
7. Typecheck de TypeScript.
8. Compilación del proyecto.

Las pruebas automatizadas no sustituyen una inspección visual real en móviles ni una prueba de concurrencia a gran escala. Todavía no se ha validado la experiencia en dispositivos físicos ni se ha medido el rendimiento con muchos jugadores.

## Arquitectura actual y límites

- Cliente: HTML, CSS y JavaScript adaptable.
- Servidor: TypeScript + Fastify.
- Datos locales de desarrollo: SQLite con claves foráneas y WAL.
- Autenticación: Argon2id y sesiones con cookie HttpOnly.
- La lógica sensible de cuenta, ubicación, viaje, batería, servicios y presencia se valida en el servidor.

No es todavía un servidor público escalable. No se ha migrado a PostgreSQL ni se han desplegado servidores de zona o un coordinador de presencia distribuido.

## Próximos bloques recomendados

1. Extender los cajeros a municipios secundarios y añadir límites, comisiones configurables y horarios.
2. Completar empresas privadas: terminal de caja para empleados, permisos granulares por acción, gastos autorizados por rol y nóminas privadas.
3. Vincular negocios con proveedores y abastecimiento mayorista, sin perder el stock compartido por localidad.
4. Dar uso jugable a los consumibles y herramientas del inventario.
5. Construir el mapa geográfico real y completar las aplicaciones telefónicas pendientes.
6. Incorporar WebSocket para mensajería/presencia y después posición/movimiento compartido.

**Regla de avance:** cada función nueva debe conectar interfaz → API → validación del servidor → persistencia → actualización visible, y tener una prueba que cubra su comportamiento principal.

 
---

## Actualización 2 de diciembre de 2026 — progresión profesional y comercio automático

El desarrollo activo continúa exclusivamente en sistemas de interfaz y backend. El mundo 3D permanece aplazado hasta autorización expresa.

### Decisión de diseño comercial

Las ventas ordinarias de los negocios no deben exigir que el jugador atienda una caja ni que interactúe físicamente con clientes NPC ficticios. El servidor simula la demanda agregada de la localidad por producto y periodo, registra el resultado económico, descuenta inventario y acredita los ingresos al negocio. No crea personajes NPC compradores ni simula una cola de clientes.

El punto de venta existente se conserva únicamente para una operación directa entre dos jugadores reales que decidan comerciar. No es un requisito para que el negocio funcione.

### Compras y almacén

- El propietario o encargado puede hacer pedidos mayoristas manuales desde la caja empresarial, incluso para comprar el primer lote sin tener que aportar inventario personal. La compra se elige de un catálogo de proveedores del sistema.
- Un trabajador puede obtener permiso de compra al mejorar el primer talento de almacén.
- La reposición automática se puede activar cuando existe un almacenero del equipo con el talento «Reposición automática».
- El propietario configura el mínimo de existencias y las unidades deseadas por pedido.
- Los pedidos descuentan fondos empresariales, añaden mercancía al inventario y dejan un registro contable y de abastecimiento.
- El talento «Compra inteligente» reduce el coste mayorista un 3 % por rango, hasta un 9 %.
- «Planificación de abastecimiento» añade dos unidades al pedido automático por rango.
- La compra manual usa el precio sugerido del catálogo de proveedores como referencia de coste mayorista (60 % antes de descuentos). El negocio define después su propio precio minorista. Es una regla inicial de balance, no un precio definitivo.

### Talentos y experiencia laboral

Se añadieron ramas específicas para todas las profesiones públicas registradas: operario eléctrico, técnico de telecomunicaciones, dependiente de comercio, almacenero y mecánico de transporte. La oferta de almacenero se añadió a Comercio y Abastecimiento.

El sistema registra experiencia por personaje y profesión. Cada hora de trabajo acreditada concede 25 XP; cada 100 XP concede un nivel y un punto de talento. Las mejoras se validan y guardan en el servidor.

Efectos conectados en esta primera entrega:
- Reparación eléctrica y de telecomunicaciones: cada rango de la mejora de reparación suma un punto de trabajo por aportación.
- Comercio: lectura de demanda aumenta seis puntos porcentuales la posibilidad de venta automática por rango; rotación de productos aumenta las unidades por operación automática.
- Almacén: control de inventario habilita pedidos manuales a los trabajadores; reposición automática desbloquea el abastecimiento programado; compra inteligente reduce costes y planificación aumenta el tamaño del pedido.
- Mecánica: productividad de taller aumenta la nómina un 3 % por rango. Las tareas de mantenimiento de flota quedan para el sistema de vehículos futuro.

### Ritmo de simulación

Para mantener coherencia con el sistema de turnos, un minuto real representa una hora simulada. La simulación de comercios procesa periodos pendientes y limita cada recuperación a 24 pasos por ejecución. Las ventas automáticas se registran de forma agregada y con claves de idempotencia para evitar duplicados.

### Estado de verificación

El código, las migraciones, las interfaces y pruebas unitarias de comercio, talentos profesionales y reglas ambientales se han preparado en la rama `feature/environmental-utility-simulation`. Esta entrega no se ha integrado en `main`; no se ha ejecutado GitHub Actions ni se declara la compilación o las pruebas como superadas. Antes de integrar la rama deben ejecutarse localmente el chequeo de tipos y la suite de pruebas, además de revisar la migración en una copia de la base de datos.

Las mejoras que todavía dependen de sistemas no construidos se muestran como «Próximamente» y el servidor impide gastar puntos en ellas. Los talentos disponibles sí tienen efectos conectados y se prueban con reglas unitarias. El control de inventario amplía el límite del pedido manual de 100 a 150 unidades según rango.

La primera compra mayorista ya no depende de que el negocio tenga una publicación minorista previa: la interfaz presenta el catálogo independiente de proveedores, carga el producto en el almacén y permite publicarlo después al precio que decida el propietario.


---

## Actualización 2 de diciembre de 2026 — clima, electricidad e internet sensibles al entorno

Esta rama amplía la simulación local de servicios. El clima es ficticio y se genera dentro del juego por provincia/localidad; no consulta pronósticos reales.

### Clima simulado
- Cinco condiciones: despejado, nublado, lluvia, tormenta eléctrica y calor intenso.
- El patrón local cambia por ciclos de cuatro horas simuladas.
- Temperatura, humedad, viento y lluvia se muestran en el panel de inicio.
- Una tormenta aumenta el daño en tendidos eléctricos, antenas y enlaces de telecomunicaciones.
- El calor intenso aumenta la demanda eléctrica y hace más probable que la red se deteriore.

### Electricidad
- Cada localidad conserva un indicador de salud de la red eléctrica y demanda estimada.
- La degradación ambiental y la demanda alta reducen la estabilidad.
- Al cruzar el umbral seguro, se registra un apagón compartido y nace una incidencia de reparación.
- El apagón afecta a los cargadores domésticos y al respaldo eléctrico de las antenas.

### Internet y antenas
- Se separan tres estados: señal móvil, disponibilidad de internet y batería del teléfono. Un daño en el enlace de fibra puede dejar barras de señal, pero cortar internet.
- La antena tiene una batería de respaldo: durante un apagón mantiene temporalmente la conexión, pero consume respaldo mientras no vuelve la electricidad.
- El deterioro de antena puede quitar la señal; un daño del enlace de retorno puede dejar señal de radio, pero cortar por completo internet.
- La interfaz presenta calidad porcentual, tipo de red (5G/4G/3G/EDGE/OFF), velocidad estimada y latencia.
- La carga estimada del proveedor reduce la calidad de conexión y añade latencia si supera el nivel seguro; la cifra de Mbps sigue siendo una estimación, no una limitación física del tamaño de los paquetes.
- Al perderse la ruta de datos, banco, mercado, chat y operaciones empresariales que requieren conexión dejan de procesarse.
- Los técnicos de telecomunicaciones pueden reparar incidencias de antena/enlace, y los operarios eléctricos las de suministro. La reparación mejora de nuevo la salud de la infraestructura.
- Cuando una avería eléctrica se debe a combustible agotado, el trabajo de reparación queda bloqueado hasta que se reponga combustible en la central.

### Tiempo de simulación
Un minuto real equivale a una hora simulada. La meteorología se conserva por localidad y la recuperación del servidor procesa como máximo 24 horas simuladas pendientes por ejecución. Al arrancar, el servidor inicializa las localidades del catálogo nacional y el temporizador avanza su simulación aunque no haya jugadores presentes. El estado se persiste en SQLite.

### Herramientas administrativas
Con `WORLD_ADMIN_TOKEN`:
- `POST /api/admin/locality-weather` permite forzar una condición ambiental de prueba: `clear`, `cloudy`, `rain`, `storm` o `heatwave`.
- `POST /api/admin/locality-services` conserva la capacidad de forzar una interrupción/restauración de electricidad o red móvil.
- `POST /api/admin/province-power/refuel` repone combustible en la central de una provincia (1-240 horas por operación).
- `POST /api/admin/province-fuel-depot/restock` repone entre 1 y 240 horas de combustible en el depósito provincial, respetando la capacidad máxima.
- `GET /api/world/service-alerts` entrega las incidencias abiertas y las reparaciones recientes de la localidad actual a todos sus ciudadanos.

La pantalla Servicios consulta esos datos desde el servidor, muestra avisos de reparación y permite consultar la logística de combustible. El abastecimiento de la central ya puede hacerse mediante transportistas con empleo y turno activo; la reposición del stock de los depósitos sigue siendo una operación administrativa/de prueba. Una condición forzada dura entre una y 24 horas simuladas (cuatro por defecto); después vuelve el patrón meteorológico automático.

### Verificación de esta entrega
Se añadieron pruebas unitarias de las reglas ambientales y una interfaz para los indicadores. Se verificó estáticamente la sintaxis de JavaScript y del Service Worker; no se ha ejecutado GitHub Actions, ni se afirma todavía que typecheck, compilación, migración y pruebas de integración hayan pasado. La rama sigue separada de `main` hasta completar esas comprobaciones.


Además, cuando el suministro sigue conectado pero su estabilidad cae, el cargador doméstico mantiene la carga a menor velocidad; si se declara apagón, el cargador se desconecta.


---

## Actualización 2 de diciembre de 2026 — plantas generadoras, distribución y operadores provinciales

Esta iteración convierte la electricidad y las telecomunicaciones en redes con infraestructura identificable, no solo porcentajes genéricos.

### Generación eléctrica
- Cada provincia tiene una central generadora persistente con tipo, potencia instalada (MW), estado de mantenimiento y reserva/capacidad de combustible.
- La central calcula el despacho frente a la carga agregada estimada de las localidades conectadas.
- El combustible se consume según la energía despachada. Por debajo de 24 horas de reserva comienza el recorte de capacidad; con el depósito vacío no hay generación térmica.
- Una capacidad insuficiente acelera el deterioro de la estabilidad; el colapso de generación puede provocar apagón en las localidades.
- Los operarios eléctricos, al completar reparaciones, recuperan también el estado de mantenimiento de la central.

### Red de distribución local
- Cada localidad posee una subestación, un alimentador y un transformador con salud independiente.
- Tormentas, viento, lluvia y picos de demanda deterioran esos activos con diferentes intensidades.
- La integridad de distribución se pondera con mayor peso del alimentador y se incorpora a la salud de la red que consulta el jugador.

### Telecomunicaciones
- Cada provincia tiene un operador de juego, un anillo troncal de fibra, capacidad agregada en Gbps y una latencia mínima de referencia.
- Cada localidad registra su nodo de acceso, estación de radio, número de torres y distancia de la ruta de fibra.
- El desgaste del anillo provincial afecta el enlace de retorno; puede perderse internet en varias localidades sin que todas pierdan la señal de radio.
- La interfaz muestra capacidad del operador y una carga estimada según los ciudadanos conectados. La congestión se informa, pero aún no limita el caudal real de paquetes.

### Administración y límites
- POST /api/admin/province-power/refuel suma entre 1 y 240 horas de reserva de combustible a la central de una provincia y requiere WORLD_ADMIN_TOKEN.
- El transporte de combustible desde el depósito provincial a la central ya es una actividad de jugador con empleo, turno y transacción idempotente. Aún no se simulan vehículos físicos ni la reposición del stock de los depósitos mediante contratos mayoristas.
- El modelo inicial asigna una central y un operador principal por provincia; no representa todavía las rutas físicas completas del sistema eléctrico nacional ni redundancia multioperador.

### Verificación de esta iteración
Se añadieron pruebas unitarias para despacho, reserva de combustible, desgaste de activos eléctricos, integridad de distribución, backbone de fibra y congestión del operador. Se comprobó estáticamente la sintaxis de JavaScript y Service Worker, IDs HTML duplicados, presencia de controles y balance de llaves CSS. Las pruebas automáticas, typecheck, compilación y migración contra una base real todavía no se han ejecutado; GitHub Actions tampoco se ha iniciado.


### Actualización de interfaz — panel de Servicios e incidencias compartidas
- Se añadió una pantalla propia de Servicios en la navegación principal y en los accesos rápidos.
- Presenta disponibilidad de electricidad e internet, clima, generación y combustible provincial, producción/demanda en MW, estado de subestación/alimentador/transformador, operador, carga de fibra y respaldo de las antenas.
- El panel muestra incidencias activas y reparaciones recientes de la localidad, con progreso y estado restaurado/en curso/pendiente.
- El panel de logística energética muestra las últimas entregas de combustible realizadas por transportistas de esa provincia, con nombre del ciudadano, cantidad y hora.
- Cada incidencia abierta permite saltar a Empleo para consultar las tareas; la autorización real para reparar sigue validándose en el servidor.
- La caché PWA se actualiza al cambiar la interfaz; esta rama usa la versión v17 tras conectar la demanda económica a las redes eléctrica y de internet.



### Actualización de interfaz — resumen nacional de servicios
- La pantalla Servicios incorpora un resumen de todas las provincias y localidades del catálogo nacional.
- Filtros para Occidente, Centro y Oriente, con disponibilidad de electricidad e internet por localidad.
- Cada provincia muestra su central, reserva de combustible, operador y salud de fibra; al desplegarla se ven las localidades con sus estados y motivos de interrupción.
- El resumen se obtiene desde `GET /api/world/infrastructure-overview`, calculado por el servidor con el estado compartido de las localidades.


---

## Actualización 2 de diciembre de 2026 — logística de combustible operada por jugadores

- Se añadió la empresa pública ficticia Logística Energética Provincial y el puesto Transportista de combustible.
- Cada provincia tiene un depósito con existencias persistentes y una central con reserva/capacidad propias.
- El transportista debe viajar a la capital de su provincia, iniciar turno, completar al menos un minuto y entregar una carga de hasta 24 horas de reserva.
- Cada turno permite una sola entrega. La transacción descuenta existencias del depósito y suma combustible a la central en una única operación; las claves de idempotencia y una restricción por turno impiden duplicados.
- La carga se limita automáticamente por el combustible disponible y por el espacio restante de la central.
- Cuando no queda combustible, los operarios eléctricos no pueden cerrar averías de suministro hasta que se complete una entrega.
- La pantalla Servicios muestra stock del depósito, reserva de la central, capacidad de carga y el formulario de entrega. El servidor valida empleo, turno, tiempo mínimo, ubicación y capacidad.
- La reposición administrativa sigue disponible como herramienta de pruebas; la ruta normal de juego ya permite abastecimiento por jugadores. La ruta administrativa adicional de depósito sirve para preparar escenarios de prueba y no sustituye la logística que realizan los transportistas.
- Se añadieron pruebas unitarias de cálculo de entrega, stock y límite de capacidad. No se han ejecutado aún; tampoco typecheck, compilación ni pruebas de integración.


### Actualización de transparencia logística
- El panel provincial ahora muestra las últimas ocho entregas de combustible realizadas por ciudadanos, con transportista, cantidad y fecha.
- El historial es compartido: cualquier jugador de la provincia puede consultar los movimientos recientes del depósito y la central.


### Actualización laboral — brigadas de mantenimiento en todo el país
- Los empleos de operario eléctrico y técnico de telecomunicaciones ya no están limitados a Centro Habana: pueden iniciar turno en cualquier localidad y reparar incidencias compartidas de esa misma localidad.
- El transportista de combustible mantiene la condición presencial en el depósito de la capital de su provincia.
- Los puestos administrativos/comerciales no relacionados con mantenimiento conservan su centro de trabajo inicial en Centro Habana.
- Se añadió una prueba unitaria de las reglas de ubicación para los tres casos; todavía no se ha ejecutado.


---

## Actualización 2 de diciembre de 2026 — mantenimiento preventivo de redes

- Operarios eléctricos y técnicos de telecomunicaciones pueden mantener infraestructura incluso cuando no hay averías abiertas.
- La pantalla Empleo muestra la acción de mantenimiento preventivo solo para los dos oficios cualificados.
- Se necesita un turno activo y completar al menos un minuto; el servidor valida especialidad, ubicación, viaje y que el turno no haya aportado ya trabajo.
- La acción mejora salud de los equipos eléctricos locales y el mantenimiento de la central provincial, o la salud de la antena/enlace y el backbone provincial.
- Los talentos de reparación aumentan los puntos de trabajo; el beneficio máximo por acción queda limitado para evitar mejoras ilimitadas.
- Si existe una avería abierta de la especialidad, el mantenimiento preventivo se bloquea y el trabajador debe utilizar la tarea de reparación compartida.
- Cada acción se guarda en `player_infrastructure_maintenance`; una restricción por turno impide repetirla en el mismo turno.
- Ruta: `POST /api/jobs/maintenance` (sesión iniciada y turno válido).

### Verificación
Se añadieron pruebas unitarias para los límites del beneficio de mantenimiento. La ruta, el registro y la interfaz se comprobaron estáticamente; no se han ejecutado aún `npm test`, typecheck, compilación ni pruebas de integración.


---

## Actualización 2 de diciembre de 2026 — transporte de combustible desde el terminal nacional

Se completó el tramo previo al abastecimiento de las centrales:
- Terminal nacional de importación persistente en Matanzas, con stock y capacidad de almacenamiento.
- El transportista inicia turno en Matanzas y carga hasta 24 horas de combustible en el camión; el servidor descuenta el terminal y registra la operación de forma atómica e idempotente.
- El conductor termina el turno, viaja al destino y el camión conserva su carga durante el desplazamiento.
- En la capital de la provincia de destino inicia otro turno y descarga en el depósito local. Si el depósito no tiene espacio para toda la carga, el sobrante permanece en el camión.
- Desde el depósito abastece la central generadora con la ruta de entrega que ya existía.
- El panel Servicios muestra existencias del terminal nacional, carga del camión, stock del depósito, reserva de la central y controles contextuales de carga/descarga/abastecimiento.
- El administrador puede simular nuevas importaciones al terminal mediante POST /api/admin/national-fuel/import; el ciclo de transporte y descarga ya utiliza rutas de jugador.
- Las tablas conservan carga a bordo, cargas desde el terminal y descargas a depósitos con claves idempotentes y restricción de una operación de cada tipo por turno.

Las pruebas de reglas puras para límites de carga y descarga se han añadido, pero todavía no se han ejecutado. Tampoco se ha hecho typecheck, compilación ni prueba de integración contra SQLite real.


## Actualización 2 de diciembre de 2026 — la economía también consume electricidad

La demanda eléctrica provincial ya no depende únicamente de una carga base y del clima:
- Cada negocio físico activo añade consumo a su localidad; los negocios digitales también añaden una carga menor.
- Los jugadores conectados aportan una carga adicional estimada.
- Las tiendas públicas con stock registrado se incluyen en el consumo local.
- El servidor agrega estas cargas con la demanda residencial/comercial de cada localidad para calcular el despacho de la central provincial.
- La pantalla Servicios muestra el desglose de negocios locales, negocios digitales, jugadores conectados y tiendas públicas, junto con los MW adicionales estimados.
- Cerrar un negocio o perder presencia online reduce ese componente cuando la simulación vuelve a calcular la demanda.

Se añadieron pruebas unitarias para el cálculo y los límites de esta carga económica. Las pruebas están escritas; aún no se han ejecutado mediante `npm test` ni CI.


## Actualización 2 de diciembre de 2026 — consumo de internet ligado a la economía

- El tráfico provincial ya no se calcula solo con presencia de jugadores: incorpora los negocios físicos activos, los negocios digitales y las tiendas públicas con stock.
- Los negocios digitales consumen más capacidad estimada que un comercio físico; cada jugador conectado y cada tienda pública agregan tráfico adicional.
- La carga resultante se compara con la capacidad Gbps del operador provincial. Cuando supera el umbral seguro, baja la calidad estimada y aumenta la latencia.
- El panel Servicios muestra cuántos negocios, jugadores y tiendas contribuyen al tráfico de la provincia.
- La carga es una estimación de simulación y todavía no limita los bytes reales enviados por HTTP.

Se añadieron pruebas unitarias para el cálculo y los límites del tráfico económico. Están escritas, pero no se han ejecutado.


## Actualización 2 de diciembre de 2026 — presencia local por eventos en vivo

- El cliente abre `GET /api/presence/stream`, un canal SSE autenticado y de solo lectura.
- El servidor publica la lista de ciudadanos conectados en la misma localidad aproximadamente cada cinco segundos, con nombre, identificador, última señal y marca del propio jugador.
- Mientras el navegador mantiene el canal abierto, la lista llega automáticamente sin consultar el endpoint de lectura a cada intervalo.
- El heartbeat HTTP sigue enviándose cada 15 segundos; mantiene la sesión presente y permite que el backend expulse jugadores que perdieron conexión.
- Al iniciar un viaje, el canal informa que la presencia local queda pausada. Al perder el acceso a internet, informa del motivo y se cierra; EventSource intenta reconectar automáticamente al recuperarse la conexión.
- Cuando EventSource no está disponible o se está reconectando, la interfaz conserva la consulta HTTP como respaldo.
- El canal se cierra al cerrar sesión o al ocultar la pestaña para no mantener conexiones innecesarias en segundo plano.

Esto hace más inmediata la lista social de la localidad, pero no replica coordenadas, movimientos, animaciones ni entidades 3D. El SSE tampoco sustituye al futuro servicio de movimiento/proximidad espacial.

### Verificación de esta iteración
Se verificó estáticamente la sintaxis de JavaScript, la presencia de la ruta SSE, los nombres de eventos compartidos entre servidor y cliente y el cierre de temporizadores/conexiones. No se ha ejecutado todavía typecheck, compilación TypeScript, pruebas HTTP reales con varias sesiones ni GitHub Actions.
