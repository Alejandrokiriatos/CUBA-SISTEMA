# Estado actual del desarrollo de interfaces

**Fecha:** 4 de diciembre de 2026  
**Rama:** `main`  
**Proyecto:** Cuba Drak

Este documento separa lo que ya está conectado al servidor de lo que solo tiene una pantalla de presentación. Ninguna etapa se considera terminada hasta superar sus pruebas funcionales y de uso.

## Trabajo implementado

### Nómina de empresas estatales vinculada a caja local
- Al finalizar un turno estatal, el salario se financia desde la cuenta de la empresa correspondiente en la provincia y localidad del trabajador.
- El débito de caja, el movimiento contable de categoría `salary`, el crédito bancario del jugador y el cierre del turno ocurren dentro de una sola transacción.
- Si la caja local no existe o no tiene fondos suficientes, no se acredita dinero ni se cierra el turno: queda activo para reintentar cuando la empresa reciba ingresos o una asignación presupuestaria.
- La liquidación utiliza una clave idempotente basada en el turno para impedir duplicados. Esta regla se aplica a las ofertas de empleo público definidas en `job-data.ts`; la nómina de negocios privados mantiene su flujo separado.
- El cálculo del salario por turno se aisló en `src/work-wages.ts` y se añadieron pruebas para minutos incompletos, límite de ocho horas y validación de importes/duración.
- No se ejecutaron compilaciones ni pruebas automatizadas en esta modificación.



### Costes operativos estatales — valoración y obligaciones pendientes
- Se añadió un catálogo explícito de coste unitario por empresa y recurso (combustible/repuestos), configurable por administración en céntimos. No se inventan precios predeterminados.
- Cada consumo físico nuevo de combustible o repuestos crea, si existe un precio configurado, una obligación pendiente vinculada al movimiento de inventario original. La clave única evita duplicar el coste al repetir una operación.
- Se añadieron consultas administrativas de obligaciones y un flujo de pago que descuenta el saldo de la cuenta estatal y registra el gasto contable en una transacción atómica.
- Si no hay precio configurado, el inventario sigue consumiéndose y queda en su libro físico, pero no se inventa una valoración monetaria. Las transferencias de inventario entre almacenes no se cobran como consumo final.
- Las obligaciones pendientes no se descuentan del saldo hasta pagarse; el pago exige fondos suficientes. La tarifa configurada se copia a cada obligación, por lo que cambiar el precio futuro no reescribe costes históricos.
- Las compras completadas en el mercado estatal acreditan automáticamente el ingreso bruto de la venta a la cuenta de `comercio-abastecimiento` de esa misma localidad. El abono comparte la transacción atómica con el cobro al jugador, la reducción del inventario y el registro de compra; usa una clave ligada a la venta para evitar duplicados.

**Pendiente:** ejecutar typecheck y pruebas en entorno local, conectar ingresos reales por servicios/ventas y añadir una interfaz administrativa para configurar precios y pagar obligaciones.

### Multijugador y presencia — base inicial
- Nuevo endpoint autenticado `GET /api/world/nearby` para consultar ciudadanos conectados en la misma provincia y localidad.
- La consulta usa una ventana de presencia reciente de 45 segundos, excluye al propio personaje y devuelve solo identificador de personaje, nombre visible y última señal.
- El listado está limitado en servidor (20 por defecto, máximo 40) y devuelve el total de ciudadanos presentes aunque la lista esté limitada.
- Durante un viaje, el endpoint no muestra ciudadanos cercanos y responde con ámbito `travel`.
- Se añadieron pruebas unitarias para validar y acotar el límite solicitado.

**Pendiente:** posiciones y movimiento en tiempo real, canales WebSocket, proximidad espacial real, pruebas con varias sesiones simultáneas y límites de carga. Esta entrega es presencia por localidad, no sincronización de avatares.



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
- Interfaz con pantalla de bloqueo, hora, escritorio de aplicaciones y navegación entre pantallas.
- Catálogo inicial de tres modelos ficticios: básico, intermedio y premium; cada uno define tamaño de pantalla, diseño exterior, memoria, almacenamiento y batería.
- Drak Market permite comprar teléfonos nuevos con efectivo o saldo bancario y guardar la propiedad en SQLite.
- El jugador puede activar dispositivos adquiridos sin borrar contactos, saldo ni progreso.
- La batería se consume según la eficiencia del modelo; el estado de energía sigue siendo autoritativo en el servidor.
- Drak Apps instala y elimina aplicaciones compatibles. El sistema protege las aplicaciones esenciales, reserva almacenamiento y calcula el tiempo de descarga según las mediciones provinciales de Internet.
- Mercado de segunda mano entre jugadores: publicar modelos que no estén activos, retirar publicaciones, comprar con banco o efectivo y transferir la propiedad en una transacción atómica.
- Aplicación Llamadas: llamadas entrantes y salientes, aceptación/rechazo, llamadas perdidas, finalización e historial. Las llamadas requieren que ambos ciudadanos estén conectados y tengan teléfono, batería y cobertura.
- Aplicación SMS independiente de TropiChat: mensajes de hasta 320 caracteres, cola de envío, demora según calidad/latencia provincial, entrega cuando el teléfono receptor está disponible y estado de lectura.
- Bandeja de notificaciones unificada: incidencias de electricidad/red móvil, SMS recibidos, llamadas perdidas, ventas del negocio y recibos de compra.
- La pantalla de bloqueo y el escritorio del CD OS muestran las dos notificaciones nuevas más recientes; la barra superior muestra el contador de avisos sin leer.
- Las aplicaciones telefónicas muestran la disponibilidad y calidad de la red móvil; la conectividad no se confunde con la batería.
- Cargador doméstico inicial disponible en la vivienda de Centro Habana. Carga provisional: +5 puntos por minuto apagado y +3 con el teléfono encendido; se desconecta al salir de la vivienda, viajar, producirse un apagón o alcanzar el 100 %.

**Pendiente:** batería independiente y desgaste por cada terminal conservado, teléfonos públicos/puntos de carga, respaldo energético, notificaciones push del sistema operativo cuando el juego está cerrado, SMS con teléfono apagado, transmisión de voz/WebRTC (las llamadas actuales son señalización y estados de llamada simulados) y pruebas completas de concurrencia y experiencia de llamada.


### Electricidad, acueducto y red móvil — etapa 4, parcial
- Estado persistente de electricidad y red móvil por localidad.
- Tablas SQLite persistentes para redes provinciales, circuitos locales, unidades generadoras y eventos de cambio de suministro.
- API administrativa protegida para configurar provincia, circuitos y unidades generadoras.
- Motor determinista de despacho en kW integrado en el servidor para el modo gestionado.
- El despacho considera disponibilidad, combustible y condición de cada unidad generadora.
- Los circuitos esenciales reciben prioridad; los circuitos explícitamente manuales o rotativos no consumen la asignación del modo gestionado.
- Cada circuito calcula generación asignada, respaldo local, porcentaje de suministro y estado.
- El almacenamiento eléctrico compartido se persiste por provincia en `power_storage_units`, con historial de carga/descarga en `power_storage_events`.
- La ruta administrativa protegida `POST /api/admin/power-grid/storage-unit` configura capacidad en kWh, potencia de carga/descarga en kW, eficiencia, estado y energía inicial.
- En despacho `managed`, las baterías descargan para cubrir el déficit que queda después de generación y respaldo local; se cargan cuando hay excedente.
- Cada flujo respeta la potencia máxima y la energía que puede entregar/absorber en el siguiente ciclo de 30 segundos; se aplican pérdidas de eficiencia al cargar y descargar.
- La energía se liquida por tiempo transcurrido y queda registrada en el historial, incluso si no hay jugadores conectados. La recuperación tras una parada se limita a siete días.
- El estado administrativo muestra energía almacenada, porcentaje, flujo y movimientos recientes. El almacenamiento aún no participa en los modos manual o rotativo.
- Los tanques individuales de las unidades generadoras se persisten y consumen litros por hora mientras el generador está activo.
- El repostaje transfiere combustible del almacén de la Empresa Eléctrica al tanque; el inventario se descuenta con control idempotente y se registra el movimiento.
- Un trabajador del servidor liquida combustible cada 30 segundos aunque no haya jugadores conectados; los eventos se registran en SQLite.
- El porcentaje de combustible de cada unidad se calcula desde el contenido del tanque y afecta su capacidad de generación.
- Cada tanque puede configurar desgaste técnico por hora de funcionamiento. Al caer la condición a 45% o menos, el servidor genera una avería preventiva y pone la unidad en mantenimiento.
- Administración puede registrar averías mecánicas, eléctricas, de combustible o sobrecalentamiento; se reduce la condición y se crea una orden de reparación para operarios eléctricos.
- Las órdenes aparecen en el sistema de empleo y requieren turno activo, materiales del almacén estatal y aportaciones de trabajo.
- Al completar la reparación se recupera la condición anterior a la avería, se restablece el estado operativo anterior y se recalcula la electricidad local.
- Las averías, el estado y la orden asociada quedan guardados en SQLite y se consultan desde el panel administrativo.
- El agua se simula por localidad con depósitos, fuente, demanda diaria, bombas y respaldo eléctrico.
- Los barrios/repartos tienen válvula, condición de tubería y equipos secundarios configurables: depósito, fuente local, bomba, respaldo, demanda y fugas.
- Una válvula cerrada aísla solo ese sector; una tubería deteriorada reduce su presión sin inventar que el acueducto local completo está caído.
- Administración puede registrar roturas de tuberías, fallos de válvulas, bombas y fuentes. Cada incidencia abre una orden para operarios de la Empresa de Acueductos.
- La reparación consume recursos del almacén estatal y, al completarse, restaura la configuración previa y cierra la incidencia.
- Las brigadas NPC se asignan por empresa y localidad según prioridad, turno activo y capacidad operativa; no requieren que un jugador esté conectado.
- Las asignaciones se conservan en SQLite con estados `en_route` y `on_site`; el trabajo comienza al llegar la hora estimada, avanza como máximo un punto por minuto y libera al trabajador cuando se cierra la orden o cambia su turno.
- Combustible y repuestos se descuentan solo cuando el trabajo queda acreditado. Si faltan materiales, la brigada queda en el lugar esperando reposición; el sistema no inventa progreso.
- El panel Empleo recibe el nombre del trabajador NPC, el estado del despacho y la hora estimada de llegada. El tiempo de llegada es una regla de juego calculada por capacidad, no una ruta geográfica real.
- La red física se modela por tramos dirigidos, con capacidad m³/h, condición, fugas, válvulas y estado activo; las rutas respetan cortes y topología.
- Las averías de tramos se aíslan por ID, abren órdenes para operarios de acueducto y restauran su configuración al concluir el mantenimiento.
- El reparto multipunto se liquida una vez por localidad e intervalo en una transacción SQLite inmediata. La capacidad de una troncal compartida no se reutiliza para varias ramas.
- El acueducto principal separa la demanda de los barrios equipados y entrega al sistema multipunto solo el volumen que queda tras cubrir la demanda no sectorizada.
- El reparto consume primero el excedente de producción y después descuenta del depósito principal el volumen que entra en la red secundaria; las pérdidas también reducen la reserva.
- SQLite guarda demanda total, entrega y déficit del intervalo. Las consultas ciudadanas reutilizan la liquidación y muestran la reserva principal que queda después del reparto.
- La pantalla de vivienda muestra disponibilidad, presión, volumen almacenado y contador doméstico.
- Cada vivienda conserva su contador en SQLite; la asignación diaria por hogar es configurable, y el historial guarda consumo y presión en cada lectura.
- El resultado de la liquidación se conserva en `locality_water_distribution_settlements`; las consultas ciudadanas y administrativas leen el mismo reparto. El ciclo autónomo lo actualiza cada 30 segundos aunque no haya jugadores conectados.
- La disponibilidad y presión del agua afectan la capacidad operativa de las empresas públicas que dependen del acueducto y agregan restricciones cuando hay interrupciones.
- Los cambios de electricidad se reflejan en `locality_infrastructure`, crean eventos/incidencias y afectan cargadores y empresas públicas.
- Los almacenes públicos activan reposición automática cuando el stock cae al 55%; se buscan excedentes de otros almacenes, se conserva una reserva mínima del 70% en el origen y se intenta recuperar el destino hasta el 60%.
- Los envíos de combustible y repuestos ya usan camiones/furgones registrados en la flota, conductores NPC en turno y asignaciones de almacén persistidas. El vehículo cambia de ubicación al llegar y queda retenido en destino si el almacén todavía no tiene espacio para descargar.
- Cada viaje consume combustible del camión y desgasta gradualmente su condición. La demora se ajusta a la capacidad operativa de transporte y al estado técnico del vehículo; es una estimación de gameplay basada en provincia, no GPS ni tráfico real.
- Administración configura la flota con `POST /api/admin/fleet/vehicles` y `POST /api/admin/public-enterprises/supply-vehicles`; consulta vehículos con `GET /api/admin/public-enterprises/supply-vehicles` y entregas con `GET /api/admin/public-enterprises/supply-deliveries`.
- La pantalla Servicios incluye un formulario para crear y asignar camiones/furgones al almacén seleccionado, además de listas con combustible, condición, capacidad, conductor, estado y hora estimada de las entregas.
- La red móvil dispone de antenas locales persistentes por provincia/localidad, con capacidad Mbps, abonados, consumo eléctrico y batería de respaldo.
- Cada antena se puede vincular a uno o varios barrios con intensidad de señal, usuarios y tráfico de fondo; varias antenas pueden cubrir una zona y su capacidad se comparte con la demanda local.
- Las baterías de antenas se descargan durante apagones y se recargan cuando vuelve la electricidad; el ciclo autónomo liquida energía cada 30 segundos sin depender de jugadores conectados.
- La demanda en kW de antenas activas se suma a los circuitos eléctricos de los modos gestionado y rotativo; las torres con averías dejan de consumir carga de red mientras permanecen desactivadas.
- Cobertura y congestión por barrio modifican la calidad, velocidad y latencia de Internet; los SMS, llamadas, mensajes, descargas y Drak Market exigen cobertura cuando hay antenas configuradas.
- Administración dispone de `POST /api/admin/mobile-network/site`, `POST /api/admin/mobile-network/coverage`, `POST /api/admin/mobile-network/site-failure` y `GET /api/admin/mobile-network/sites` para configurar antenas, cobertura, averías y progreso de reparación.
- Las averías de antenas generan órdenes de trabajo para `tecnico-telecom`; los técnicos pueden iniciar turno en la localidad de la reparación, consumir repuestos/combustible y devolver la antena al servicio. Los avisos de restablecimiento esperan hasta que la cobertura esté realmente recuperada.
- API protegida para consultar los servicios de la localidad actual y API ciudadana para consultar el estado eléctrico provincial/local.

La administración requiere `WORLD_ADMIN_TOKEN` en el entorno y la cabecera `x-world-admin-token`. Las rutas administrativas no están disponibles para cuentas normales.

**Pendiente:** calibrar la relación de demandas agregadas con las configuraciones de cada barrio; hacer que los contadores domésticos descuenten el consumo real del depósito; incorporar cisternas de agua, depósitos intermedios, rutas de retorno y más tipos de insumos; añadir respaldo doméstico; profundizar la simulación de backhaul, propagación geográfica/interferencias y conmutación entre celdas; incorporar telemetría histórica de antenas; terminar paneles administrativos visuales y ejecutar pruebas funcionales completas. El modelo usa parámetros configurables y observaciones agregadas, no telemetría por circuito, barrio o vivienda.

### Presencia de jugadores — sistema inicial del servidor
- El cliente autenticado envía una señal de presencia cada 15 segundos.
- Una presencia se considera activa durante 45 segundos desde su última señal.
- El servidor determina la provincia y localidad desde el personaje; el cliente no puede declarar la ubicación de otro jugador.
- La interfaz muestra hasta 30 ciudadanos conectados en la misma localidad y el número total registrado.
- El servidor elimina registros muy antiguos y retira la presencia cuando se cierra la última sesión de una cuenta.
- La salida de una localidad durante un viaje se gestiona desde el servidor.

**Importante:** esto es presencia por localidad mediante solicitudes HTTP periódicas. Todavía no es sincronización multijugador en tiempo real: no hay posiciones 3D, movimiento compartido, avatares visibles, proximidad por coordenadas ni servidor WebSocket.

### Aplicación web instalable
- Manifest, icono SVG y opción de instalación cuando el navegador ofrece el evento de instalación.
- Service worker que mantiene en caché la interfaz estática.
- Las rutas `/api/` nunca se leen desde caché: los datos del juego siempre deben venir del servidor.
- El modo sin conexión permite cargar la carcasa visual, pero no iniciar sesión ni jugar sin backend.

## Interfaz disponible

La aplicación tiene:
- Acceso y creación de cuenta.
- Panel de inicio con ubicación, dispositivo, servidor, electricidad y red móvil.
- Navegación principal: Inicio, Teléfono, Chat, Mapa, Transporte, Mercado, Empleo, Empresas, Economía y Perfil.
- Teléfono CS OS con iconos SVG propios, fondos ilustrados y cuadrícula adaptada a pantallas táctiles.
- Teléfono virtual con bloqueo ilustrado, inicio de cuatro columnas, Ajustes, batería, catálogo de modelos, Drak Apps, Llamadas, SMS, mercado de teléfonos nuevos y segunda mano.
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

**Límites actuales:** TropiChat continúa utilizando solicitudes HTTP periódicas y no tiene WebSocket ni notificaciones push. Las llamadas del teléfono usan sondeo del servidor y requieren que ambos ciudadanos mantengan presencia activa. Los SMS tienen su propio buzón persistente, separado de TropiChat. Un ciclo de servidor procesa el envío y la entrega en segundo plano sin depender de consultas de la interfaz. El CD OS muestra avisos de SMS recibidos, llamadas perdidas, incidencias locales y actividad empresarial; la vista previa se refresca mientras el cliente está conectado. No hay audio real ni WebRTC para las llamadas, ni notificaciones push nativas con el juego cerrado.

### Comunicaciones telefónicas — primera versión conectada
- Llamadas y SMS tienen tablas persistentes independientes de player_messages.
- Las llamadas registran dirección, estado de timbrado, aceptación, duración, motivo de finalización e indicador de calidad provincial.
- Las llamadas entrantes expiran si nadie responde; el ciclo del servidor registra la llamada perdida sin esperar a que el destinatario abra la aplicación.
- Las llamadas activas se cierran desde el ciclo del servidor si uno de los participantes pierde presencia, cobertura, batería, teléfono encendido o deja de estar disponible por viaje.
- Los SMS guardan identificador idempotente, cola, tiempo estimado de envío, entrega y lectura.
- Un trabajador del servidor recorre las colas salientes y los buzones pendientes cada tres segundos, aunque no haya pantallas de teléfono abiertas.
- Si el emisor pierde cobertura, batería o energía, el SMS vuelve a la cola y reanuda el envío cuando recupera las condiciones.
- La entrega al destinatario se realiza aunque su jugador esté desconectado, siempre que el teléfono permanezca encendido, tenga batería y disponga de red móvil; abrir la conversación marca el SMS como leído.
- La calidad provincial y la latencia modifican el tiempo de entrega de SMS; la velocidad de descarga provincial modifica el tiempo de instalación de aplicaciones.
- Las aplicaciones muestran contadores de llamadas perdidas/entrantes y SMS no leídos cuando se abre el teléfono.

### Aplicaciones sociales del teléfono — etapa 5, primera versión

- **TropiChat:** aplicación de mensajería con identidad visual propia; utiliza las conversaciones privadas persistentes del servidor y permite abrir directamente el chat de un contacto guardado.
- **MiBarrio:** red social de amistades sin publicaciones multimedia. No tiene selector de archivos ni función para subir fotos o vídeos.
- La sección «Desde tu agenda» muestra los ciudadanos que ya están guardados en Contactos y permite enviarles una solicitud de amistad.
- Las solicitudes se guardan en `player_social_friendships`; el destinatario puede aceptar o rechazar.
- La pestaña de amigos muestra las amistades aceptadas y un botón para abrir su conversación en TropiChat.
- Las solicitudes nuevas se limitan a contactos guardados; no se puede buscar ni agregar cuentas arbitrarias desde el navegador.
- El sistema respeta los bloqueos de comunicación existentes.
- La relación de amistad es independiente de la agenda: guardar a alguien como contacto no lo convierte automáticamente en amigo de MiBarrio.

**Límites actuales:** no existen publicaciones públicas, fotos, vídeos, historias, grupos, llamadas, notificaciones push ni WebSocket. MiBarrio es deliberadamente una red de amistades y acceso al chat de texto, no un muro multimedia.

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
- Catálogo inicial de cuatro empresas públicas ficticias: electricidad, telecomunicaciones, comercio/abastecimiento y transporte.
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
- La cobertura de las empresas públicas se calcula por localidad contando empleados contratados, jugadores con turno activo y guardias NPC diurnas/nocturnas.
- El tope administrativo limita la cobertura efectiva, pero no reemplaza trabajadores reales.
- Las guardias NPC mantienen capacidad básica sin jugadores trabajando; ahora son un recuento automático, no NPC visibles ni personajes con rutas 3D.
- Las averías de electricidad o red móvil generan incidencias compartidas por localidad.
- Un operario eléctrico puede reparar incidencias eléctricas y un técnico de telecomunicaciones puede reparar incidencias de red móvil.
- Cada turno de al menos un minuto aporta un punto como máximo una vez por turno. El trabajo requerido se calcula entre 3 y 5 puntos según la capacidad operativa de la empresa pública responsable: una empresa debilitada tarda más en reparar. Al completar el trabajo, el servicio se restablece para todos los jugadores de la localidad.
- La interfaz muestra averías abiertas, progreso comunitario, disponibilidad del trabajador y resultado de la reparación.

**Pendiente:** tareas laborales con variedad de objetivos, formación/certificados, ascensos, turnos de NPC y efectos del trabajo sobre comercios y transporte. La duración acelerada, la escala de 3–5 puntos de reparación y el salario mensual son reglas provisionales del prototipo y deberán balancearse.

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

**Pendiente:** proveedores y almacenes centrales, reposición automática, compras mayoristas, distribución entre localidades y entregas rastreables. El mercado ya publica productos de negocios ciudadanos, pero faltan ventas directas entre jugadores, proveedores NPC y una cadena de abastecimiento nacional. Las existencias iniciales y los precios actuales siguen siendo datos de prototipo.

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
- Producción física inicial para negocios locales del sector productivo: receta de pan (harina + levadura) y material de reparación (madera + acero). Las cuatro materias primas ya están disponibles para compra en tiendas locales.
- Los lotes reservan y descuentan las materias primas en una transacción SQLite al iniciarse; el producto terminado no aparece inmediatamente, sino cuando vence el tiempo de fabricación procesado por un ciclo autónomo cada 5 segundos.
- Si el almacén no tiene capacidad para el producto terminado, el lote pasa a `waiting_capacity` y se completa cuando vuelve a existir espacio. Los lotes y su idempotencia quedan persistidos.
- API: `GET /api/businesses/production/recipes`, `POST /api/businesses/:businessId/production` y `GET /api/businesses/:businessId/production`.
- La interfaz de Empresas permite iniciar lotes y consultar su progreso/estado; por ahora existen dos recetas iniciales, no una cadena industrial completa.
- Catálogo comercial de productos basado en objetos existentes, con precio en CUP y opción de publicar o retirar del mercado.
- Los negocios locales aparecen en la sección “Negocios de ciudadanos” del mercado de su localidad.
- Los compradores pueden pagar en efectivo o por banco desde el mercado o mediante el terminal de caja de la empresa.
- El propietario, encargado o cajero puede cobrar a un contacto que esté en la misma localidad; el servidor comprueba rol, relación, bloqueos, teléfono, red móvil, ubicación, saldo y existencias.
- La venta reduce el stock empresarial, entrega el objeto al inventario del comprador y acredita la caja de la empresa en una transacción atómica.
- Cada venta queda en el libro de movimientos empresarial y usa idempotencia para evitar cobros o entregas duplicados.
- El propietario, encargado o cajero abre un turno individual con un fondo inicial procedente de la caja empresarial.
- El POS exige un turno abierto; cada venta queda asociada al empleado y al turno que la procesó.
- Los pagos bancarios se acreditan inmediatamente a la cuenta de la empresa; los pagos en efectivo se contabilizan en la caja física del turno y no duplican el saldo bancario empresarial.
- El cierre suma el fondo inicial y las ventas en efectivo, recibe el efectivo contado y calcula la diferencia de arqueo.
- Al cerrar, el efectivo contado se devuelve a la caja empresarial en la misma transacción que marca el turno como cerrado.
- Aperturas y cierres son persistentes; la apertura es idempotente y repetir el cierre con la misma cifra no vuelve a acreditar dinero.
- La consulta empresarial devuelve los cinco últimos turnos del empleado, con fondo, ventas en efectivo, importe esperado, efectivo contado y diferencia.
- Un empleado no puede ser retirado ni degradado a trabajador mientras tenga un turno de caja abierto.
- El terminal POS muestra el importe total antes de cobrar y permite seleccionar cliente, producto, cantidad y método de pago.
- El cajero puede consultar sus propias ventas recientes; el propietario ve el libro completo de la empresa.
- Los compradores reciben recibos privados de sus compras en negocios ciudadanos, separados de las compras a tiendas comunitarias.
- Los integrantes de una empresa no pueden comprar existencias de su propio negocio.
- Propietario y encargado pueden administrar el stock y el catálogo; el cajero puede procesar ventas desde el POS y el trabajador no puede modificar inventario ni cobrar ventas.

**Límites actuales:** el catálogo solo admite objetos predefinidos del juego; no hay creación libre de artículos, proveedores NPC, compras mayoristas, pedidos, entregas, impuestos, comisiones, sucursales, nóminas privadas ni comprobante fiscal. El arqueo compara efectivo declarado con el esperado y conserva las últimas cinco sesiones visibles al empleado; todavía no inicia una investigación automática, sanciones ni informes globales exportables. El trabajador no puede cobrar y los permisos manager/cashier siguen acotados.

## Rediseño visual de la interfaz — diciembre de 2026

### Renovación del teléfono móvil

- Se reorganizó la pantalla de inicio del CS OS en cuatro columnas para facilitar el uso táctil en orientación vertical.
- Se añadió un fondo ilustrado propio de un barrio caribeño y ocho iconos SVG caricaturescos para las aplicaciones principales.
- Se diseñaron visualmente MiBarrio y TropiChat con estilos diferenciados: morado para la red de amistades y verde tropical para la mensajería.
- Las vistas internas se adaptan al área del teléfono con desplazamiento propio, tarjetas compactas y botones grandes.
- El módulo conserva el funcionamiento en pantalla pequeña y reubica la información del dispositivo debajo del teléfono.


Se inició una renovación visual de la aplicación para que se perciba como un videojuego social y de simulación, no como un panel de comercio electrónico:

- Nueva identidad cromática caribeña: verdes tropicales, turquesa, coral, arena y dorado.
- Acceso al mundo con ilustración de barrio cubano y composición cinematográfica.
- HUD de jugador con avatar, ubicación y estado del servidor.
- Navegación lateral estilo videojuego en escritorio y barra adaptable en móvil.
- Inicio con panel ilustrado, accesos rápidos, estado del mundo y presencia.
- Nueva carta ilustrada 2D del archipiélago con marcadores clicables de provincias.
- Integración de transporte y flotas dentro de la navegación del juego; la ruta antigua `/flotas.html` redirige al módulo integrado.
- Dirección visual móvil arcade-caribeña basada en la referencia aportada: cielo azul, superficies claras, colores vivos, contornos oscuros y botones con relieve 3D.
- La misma identidad ya se aplica también a la pantalla de acceso y registro; los campos, botones y tarjetas usan el mismo lenguaje visual.
- El diseño móvil es una capa 2D de interfaz. No equivale todavía a un escenario 3D jugable ni a personajes 3D; la construcción del mundo 3D permanece separada.
- Navegación móvil inferior de cinco accesos (Inicio, Mapa, Teléfono, Chat y Más); el centro Más conserva acceso a Empleo, Mercado, Transporte, Empresas, Economía y Perfil.
- El saldo que aparece en la cabecera móvil procede del efectivo devuelto por `/api/economy`; el contador de chat se sincroniza con mensajes no leídos.
- Menú principal renovado con portada ilustrada del barrio, ocho accesos rápidos a las áreas del juego, indicadores de localidad/servicios y presencia multijugador; diseño adaptable a escritorio y móvil.
- Rediseño visual compartido para teléfono, chat, empleo, empresas, mercado, economía, banco e inventario.
- Animaciones de transición, pulsos de estado y microinteracciones; se respeta `prefers-reduced-motion`.
- Actualización del caché PWA para entregar los nuevos estilos e ilustraciones.

**Límite cartográfico:** la nueva imagen es una ilustración de interfaz. Los puntos de las provincias son posiciones de navegación aproximadas y no coordenadas geográficas oficiales ni sustituyen el futuro mapa georreferenciado validado.

**Alcance:** se renovó la capa visual y se integró el centro de flotas; se conservaron los identificadores y formularios existentes para no romper las operaciones ya conectadas al servidor. La inspección visual real en el navegador y el ajuste fino de cada pantalla siguen pendientes.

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
2. Completar empresas privadas: historial de arqueos, permisos granulares por acción, gastos autorizados por rol y nóminas privadas.
3. Vincular negocios con proveedores y abastecimiento mayorista, sin perder el stock compartido por localidad.
4. Dar uso jugable a los consumibles y herramientas del inventario.
5. Construir el mapa geográfico real y completar las aplicaciones telefónicas pendientes.
6. Incorporar WebSocket para mensajería/presencia y después posición/movimiento compartido.

**Regla de avance:** cada función nueva debe conectar interfaz → API → validación del servidor → persistencia → actualización visible, y tener una prueba que cubra su comportamiento principal.


## Identidad
El nombre visible del juego y de la PWA se actualizó a **Cuba Drak**. Los identificadores técnicos históricos del repositorio y almacenamiento se mantienen temporalmente para evitar migraciones innecesarias.


## Boletín local — sistema conectado
- Nuevo endpoint autenticado `GET /api/world/events`.
- Consulta únicamente incidencias de electricidad y red móvil guardadas por el servidor para la localidad actual.
- Muestra averías abiertas y reparaciones resueltas en los últimos siete días, con progreso y hora registrada.
- El panel del inicio se actualiza al iniciar sesión, al recuperar visibilidad y cada 15 segundos.
- Durante un viaje el boletín se pausa y vuelve a consultar al llegar a destino.
- No se inventan noticias ni se marcan servicios como restablecidos sin que la incidencia pase a estado resuelto.

**Pendiente:** notificaciones push del dispositivo cuando el juego está cerrado, boletín provincial/nacional y eventos económicos o comunitarios. Los avisos locales ya cuentan con estados leído/no leído y se muestran en el CD OS.


## Centro de avisos persistentes
- `player_notifications` conserva los avisos de apagones e interrupciones/restauraciones de red por personaje y localidad.
- `player_device_notifications` añade avisos de comunicaciones y actividad comercial con una clave de origen para evitar duplicados.
- La bandeja unificada reúne incidencias locales, SMS recibidos, llamadas perdidas, ventas para los integrantes del negocio y recibos de compra para el cliente.
- Las dos alertas nuevas más recientes se muestran en la pantalla de bloqueo y el escritorio del CD OS; la campana del teléfono y el HUD reflejan el total de avisos sin leer.
- La API autenticada permite consultar, marcar avisos individualmente y marcar todas las categorías como leídas.
- Los avisos persisten aunque el personaje se desconecte; la vista previa se actualiza cuando el cliente vuelve a conectarse.

**Pendiente:** push del navegador/sistema operativo cuando el juego está cerrado; preferencias para silenciar categorías; avisos de llegadas de viaje, transferencias/nóminas, nuevas ofertas o invitaciones, y mensajes nuevos de TropiChat; boletín provincial/nacional y eventos comunitarios/económicos.


## Electricidad, Internet y empresas estatales — bloque de prioridad nacional

### Red eléctrica y apagones
- La red tiene persistencia para despacho provincial, circuitos locales, unidades generadoras e historial de eventos.
- Los modos disponibles son manual, rotativo y despacho por disponibilidad de generación.
- Una unidad generadora calcula su aportación con capacidad, disponibilidad, combustible y condición.
- En despacho administrado, el servidor distribuye generación simulada por prioridad de circuito y toma en cuenta respaldo local.
- En modo rotativo, el horario define cuándo puede energizarse el circuito, pero el tramo activo sigue limitado por generación disponible, demanda y respaldo; el corte programado no convierte una red sin generación en suministro disponible.
- Los horarios rotativos se evalúan en servidor cada 30 segundos, incluso sin jugadores conectados, y también al iniciar actividad o consultar servicios.
- Los cambios de suministro actualizan infraestructura local, paran cargadores, notifican ciudadanos, abren o resuelven incidencias y recalculan las empresas públicas.
- Existe una pantalla de estado de circuito y un bloque administrativo para configurar provincias, circuitos y unidades generadoras, protegido por `WORLD_ADMIN_TOKEN`.
- La consulta administrativa muestra disponibilidad calculada, porcentaje de suministro, siguiente cambio de rotación y capacidad operativa de las cuatro empresas públicas en cada localidad configurada.

### Datos publicados de electricidad
- Se conserva un histórico nacional de partes de la Unión Eléctrica con MW disponibles, demanda máxima, déficit y afectación prevista.
- El servidor intenta refrescar el parte nacional desde El Alambique aproximadamente cada hora y mantiene los últimos datos válidos si la fuente no responde.
- Un ciclo automático del servidor revisa las fuentes públicas cada cinco minutos, incluso sin jugadores conectados; cada importador conserva su propia ventana de caché y mantiene los últimos datos válidos si el origen falla.
- Se importa también el conjunto diario de las empresas eléctricas provinciales. Se guarda por provincia y fecha: máxima afectación, último dato de carga/afectación, horas de servicio, circuitos y comentarios.
- La interfaz muestra exclusivamente el historial de la provincia actual; no ordena ni suma provincias, porque las observaciones pueden corresponder a diferentes horas y métodos de reporte. Pinar del Río y Guantánamo no tienen registros en el conjunto público consultado.
- El parte provincial refleja publicaciones del día anterior y de la mañana del día de la fecha hasta la hora de corte que indica la fuente. No es telemetría instantánea de la casa del jugador.

### Internet y mensajería
- Las velocidades de referencia provinciales usan observaciones agregadas de siete días, con número de pruebas, descarga, subida y latencia.
- El servidor actualiza desde la página de Cuba Internet Monitor/CubaPK el ranking provincial cada seis horas. Requiere al menos 12 filas válidas de las 16 provincias del juego y solo actualiza los registros que coinciden con el catálogo; si falla la descarga o cambia la página, conserva los últimos datos válidos.
- El índice nacional se consulta cada cinco minutos y su último valor válido se guarda en SQLite, por lo que se recupera tras reiniciar el servidor.
- La fuente publica una ventana móvil de 168 horas, sin timestamp exacto por medición. La hora de importación se guarda aparte y no se presenta como hora de cada prueba.
- La capacidad de la empresa estatal de telecomunicaciones añade congestión a la calidad calculada. Los mensajes sufren retrasos y las incidencias de red requieren 3–5 puntos de trabajo según la capacidad de la empresa pública.
- El último índice nacional de CubaPK se guarda en SQLite y se recupera después de reiniciar el servidor.
- TropiChat aplica un retardo simulado a los mensajes según la calidad provincial, latencia, apagón y lectura nacional. Los mensajes permanecen en cola cuando no hay señal, batería o conexión válida y reanudan el envío al recuperar el servicio.
- Se conservan los estados de cola, envío, enviado, entregado y leído, además de idempotencia para no duplicar mensajes al reintentar.

### Efectos y gestión de las empresas públicas
- Electricidad e Internet modifican la capacidad operativa de electricidad, telecomunicaciones, comercio/abastecimiento y transporte provincial.
- Cada empresa tiene controles persistentes por provincia y localidad para cobertura de personal, reserva de combustible, repuestos y condición de equipos. Se guardan en `public_enterprise_resource_controls`, con historial separado de cambios administrativos.
- Cada salida de un vehículo de transporte consume automáticamente un punto de la reserva estatal de combustible, dentro de la misma transacción que registra el viaje y el combustible del vehículo. El consumo queda en el historial; al agotarse la reserva, la empresa pierde capacidad y no puede seguir sacando vehículos.
- El administrador puede ajustar esos cuatro recursos en la pantalla Servicios, junto a la gestión de red eléctrica, con `WORLD_ADMIN_TOKEN`. El cambio recalcula inmediatamente la capacidad y las restricciones de la empresa.
- La falta total de personal detiene la operación; sin combustible el transporte no puede sacar vehículos, y la escasez extrema de repuestos o el mal estado de equipos limita los servicios técnicos.
- Los niveles iniciales son 100% para no penalizar empresas sin configuración. Son parámetros de simulación, no inventarios ni cifras reales verificadas.
- El mercado estatal limita la cantidad por compra si el servicio comercial está en capacidad crítica y detiene ventas cuando la empresa está paralizada.
- Las rutas de transporte tardan más y consumen combustible adicional en condiciones degradadas; no admiten nuevos pasajeros cuando la empresa de transporte queda paralizada.
- Empleo y Servicios presentan el nivel operativo, la preparación de recursos y las restricciones. Los pesos y umbrales son reglas explícitas de gameplay, todavía sujetas a balance.

### Mi Vivienda
- El ciudadano tiene una residencia principal persistente con dirección, tipo, contador eléctrico y conexión de agua.
- El domicilio se puede corregir desde la aplicación Mi Vivienda.
- Una mudanza requiere que el personaje llegue primero a la nueva localidad y confirme el cambio; queda guardada en el historial y se traslada la asociación del cargador doméstico.
- El estado eléctrico, el Internet provincial y el cargador del hogar se muestran en la ficha de residencia.

**Pendiente antes de ampliar otros sistemas:** enlazar la cobertura administrativa de personal con trabajadores reales y turnos de NPC; convertir los porcentajes de combustible y repuestos en inventarios consumibles con almacenes, compras, entregas y gastos; crear órdenes de mantenimiento y trabajos técnicos propios de cada empresa; añadir agua y saneamiento; e incorporar facturación y consumo por contador de cada vivienda. Los datos reales nacionales/provinciales deben seguir separados de los parámetros simulados de cada circuito y barrio.


### Empresas estatales — plantilla e inventarios
- Las guardias NPC tienen roster persistente de nombres/oficios por empresa, provincia, localidad y turno. Son datos de simulación backend, todavía no personajes visibles.
- Combustible y repuestos se guardan como existencias simuladas (litros y piezas), con capacidad y libro de movimientos idempotente. Los porcentajes se calculan desde cantidades; los controles administrativos modifican el stock.
- Las salidas de vehículos descuentan litros de la reserva. Existe una ruta administrativa protegida para reponer combustible y repuestos.
- Pendiente de esta prioridad: órdenes preventivas de mantenimiento, abastecimiento de almacenes, turnos/costes de NPC y tareas técnicas específicas de cada empresa.


**Interfaz añadida:** las fichas de empresas muestran la guardia NPC del turno actual y las cantidades/capacidades de combustible y repuestos. El panel administrativo permite registrar una entrada de almacén por cantidad con clave idempotente.


### Mantenimiento técnico de empresas estatales
- Las incidencias de electricidad y telecomunicaciones tienen órdenes de trabajo vinculadas automáticamente a la empresa y al empleo técnico responsable.
- Administración puede crear órdenes preventivas para electricidad, telecomunicaciones, comercio y transporte, con prioridad, puntos de trabajo y consumo de combustible/repuestos.
- La lista de Empleo muestra las órdenes preventivas y el trabajador solo puede contribuir con el oficio, empresa, localidad y turno correctos.
- Cada contribución consume el stock configurado y deja registro de empleado, turno y materiales; el turno solo puede usarse una vez para una aportación.
- Terminar una orden preventiva recupera cinco puntos de condición de equipos (hasta 100). La reparación de averías mantiene el restablecimiento del servicio para todos los ciudadanos.
- Se añadieron pruebas de integración para creación de orden, elegibilidad del trabajador, consumo de piezas y rechazo de una segunda contribución. No se ejecutaron en este cambio.

**Interfaz administrativa:** se añadió un formulario para crear órdenes preventivas por empresa/oficio, localidad, prioridad, aportaciones requeridas y consumo de almacén por avance. Los trabajadores elegibles las reciben en Empleo.


### Acueducto por barrios: depósitos secundarios y bombeo

- Se añadió `src/water-sector-network.ts` para combinar suministro principal, depósito del barrio y bombeo de una fuente secundaria.
- Se añadió persistencia SQLite en `locality_water_sector_equipment`, con capacidad, reserva, demanda, fuente, bomba, respaldo, consumo energético, fugas y prioridad de distribución.
- `POST /api/admin/water/sector-equipment` configura el equipo de un barrio ya registrado.
- `GET /api/admin/water/sector-equipment` devuelve la misma liquidación multipunto persistida que utiliza el estado ciudadano.
- `GET /api/world/water` incorpora el estado secundario del barrio de residencia en `network.secondaryEquipment` cuando existe configuración.
- Las válvulas cerradas conservan el depósito; la bomba usa respaldo cuando falta electricidad; las fugas reducen el volumen entregado.
- Se añadieron pruebas unitarias de bombeo, reservas, fugas y asignación multipunto. La liquidación de equipos se ejecuta de forma atómica cada 30 segundos, incluso sin jugadores conectados. No se ejecutaron pruebas, typecheck ni CI en esta sesión.
- Pendiente: unificar el depósito principal con la demanda de viviendas y sectores sin equipo secundario, añadir panel administrativo visual y validar con una base SQLite de prueba.


### Red hídrica por tramos — base técnica añadida
- Se creó `locality_water_pipe_segments` para guardar tramos dirigidos por provincia/localidad, con nodos, capacidad horaria, condición, fugas, válvula y estado activo.
- Se creó `routeWaterThroughSegments`: busca rutas entre nodos, evita ciclos, respeta válvulas cerradas y tramos inactivos/deteriorados, limita el transporte por el cuello de botella y acumula pérdidas.
- Se añadieron pruebas unitarias para rutas conectadas, pérdidas, aislamiento, ciclos, tramos inactivos y tiempos/cantidades inválidos.

**Integración completada en bloques posteriores:** endpoints administrativos de tramos, enrutamiento del suministro de barrios equipados, averías y órdenes por tramo, avisos ciudadanos y liquidación multipunto persistida. No se declara validación end-to-end.


### Integración inicial de tuberías con suministro por barrio
- Se añadieron endpoints administrativos de alta/actualización y consulta de tramos.
- El suministro principal de un barrio con equipo secundario ahora atraviesa la ruta configurada desde `source` hasta `neighborhood:<barrio>`; las capacidades, válvulas, condición y fugas de los tramos pueden reducir o bloquear el volumen recibido.
- Si no hay tramos registrados, el servidor usa conexiones directas virtuales pero conserva un único presupuesto de fuente compartido.
- La distribución multipunto se liquida en conjunto; las prioridades se configuran entre 0 y 100 y las consultas no vuelven a repartir el mismo intervalo.


### Averías de tuberías por tramo — etapa 4
- La API administrativa de averías acepta `pipeSegmentId` para roturas y fallos de válvula localizados.
- Se desactiva únicamente el tramo averiado y se conserva su estado anterior para la reparación.
- Se genera una orden de trabajo de la empresa estatal de acueducto, reutilizando turnos y aportaciones de empleados.
- Al completar el mantenimiento se restaura el estado anterior del tramo; las rutas hidráulicas vuelven a poder utilizarlo.
- La base SQLite incorpora columnas aditivas para asociar incidente y tramo y recuperar sus valores anteriores.
- Completado: los avisos de corte/restablecimiento por tramo se integran en la bandeja existente; la asignación multipunto y su persistencia están documentadas. Pendiente: pruebas de integración con rutas alternativas y residentes reales.


### Notificaciones ciudadanas de agua — integración en bandeja existente
- Se amplió la categoría permitida de `player_notifications` con `water` mediante migración aditiva que copia los avisos existentes y conserva sus estados de lectura.
- Las incidencias de barrio se notifican a residentes con vivienda en ese barrio; los fallos de fuente/bomba se notifican a la localidad.
- Para averías por tramo se calcula el conjunto de barrios que pierde ruta desde `source` al comparar la red aislada con la red hipotéticamente restaurada. Si existe ruta alternativa, ese barrio no recibe aviso de corte por ese tramo.
- Al finalizar la orden de acueducto se envía aviso de restablecimiento a la misma zona afectada.
- Los avisos son persistentes y aparecen en la API de notificaciones existente.
- Pendiente de validación: ejecutar typecheck, pruebas SQLite y pruebas de integración con rutas alternativas y residentes reales. No se ejecutó GitHub Actions.


### Nómina de negocios privados — primera versión
- El propietario puede liquidar salarios a empleados activos (encargados, cajeros y trabajadores) desde la caja empresarial.
- El pago se transfiere directamente a la cuenta bancaria del empleado; no exige que el destinatario esté conectado.
- Cada movimiento conserva empleado, importe, período AAAA-MM, concepto, fecha y clave de idempotencia.
- El débito empresarial y el abono bancario se ejecutan en una sola transacción SQLite: si falla una parte, se revierte todo.
- El empleado consulta sus propios pagos; el propietario consulta el historial completo del negocio.
- La interfaz de Empresas incorpora formulario de nómina e historial de pagos.
- Limitación explícita: el propietario liquida manualmente cada pago; aún no existen contratos salariales ni calendario automático.


### Costos operativos privados — primera versión
- El propietario configura un costo fijo diario en CUP para su negocio.
- El primer cargo se programa 24 horas después de guardar la configuración; cambiar el importe conserva la fecha de cobro ya programada.
- Un ciclo autónomo del servidor liquida cargos vencidos cada minuto, incluso sin jugadores conectados, y recupera hasta 30 días pendientes por ciclo.
- El servidor nunca permite que la caja empresarial quede en negativo. Si no hay saldo suficiente, registra el cargo como impagado y continúa con el siguiente vencimiento diario.
- Los cargos pagados aparecen en el libro contable como gastos; los impagos quedan visibles en el historial de costos.
- El propietario puede consultar y desactivar el cobro automático estableciendo el costo diario en cero.
- Limitación: los impagos se registran, pero todavía no generan suspensión automática ni un sistema de deuda/reconexión del negocio.


### Revisión de estabilidad del acueducto — 4 de diciembre de 2026
- Se corrigió una declaración duplicada y ajena al formulario de vivienda que impedía compilar `src/server.ts`; la variable de tramo se eliminó de ese endpoint y permanece únicamente en la administración de averías hidráulicas.
- El enrutador de tuberías evalúa rutas alternativas simples y selecciona la que entrega mayor volumen efectivo. El reparto multipunto prioriza además las rutas con mayor eficiencia hidráulica antes de desempatar por longitud; se añadieron pruebas para comparar rutas cortas deterioradas con rutas alternativas sanas.
- La búsqueda de rutas y la enumeración de rutas para el reparto multipunto tienen un límite de exploración de 5.000 expansiones para evitar crecimiento descontrolado en topologías densas.
- Se mantienen los presupuestos compartidos por troncal, pérdidas por condición/fugas y prioridad de barrios.
- Validación pendiente: no se ejecutaron pruebas, typecheck ni compilación; tampoco se disparó GitHub Actions. La integración hidráulica aún requiere pruebas con SQLite temporal y rutas alternativas con residentes/órdenes reales.


### Abastecimiento mayorista y reposición comercial — avance económico
- El comercio estatal mantiene inventario mayorista persistente por producto, provincia y localidad en `public_enterprise_goods_stock`; cada entrada y salida queda registrada en un libro de movimientos con clave idempotente.
- Las tiendas mantienen existencias propias. Cuando una tienda cae al umbral de reposición, el ciclo busca almacenes con el mismo producto, priorizando su localidad, luego su provincia y finalmente otras provincias.
- Los despachos descuentan la mercancía del almacén de origen al salir y la incorporan al estante únicamente cuando la entrega llega y existe personal receptor disponible.
- La distribución consume combustible del inventario de Transporte Provincial; la demora se calcula según la ruta provincial configurada.
- Se conserva una reserva mínima del 30% de la capacidad del almacén de origen. El destino no recibe más de lo necesario para volver al nivel objetivo ni supera su capacidad.
- Se añadió `calculateMarketWarehouseDispatch` como regla pura compartida por el despacho y las pruebas: calcula umbral de reposición, reserva, excedente utilizable, entrega parcial y déficit restante.
- Se añadieron pruebas unitarias para reserva, falta de mercancía, reposición parcial, umbral y entradas inválidas.
- Administración dispone de consulta de almacenes, reposición administrativa idempotente y consulta de entregas comerciales mediante las rutas `/api/admin/market/warehouses`, `/api/admin/market/warehouse-restock` y `/api/admin/market/supply-deliveries`.

**Pendiente antes de considerar cerrado este sistema:** ejecutar las pruebas localmente; validar con una base SQLite real una entrega entre dos provincias; integrar los vehículos de carga de forma explícita en las entregas comerciales (actualmente la entrega comercial registra conductor y consumo de combustible, pero no asigna un vehículo concreto); y añadir paneles de análisis de escasez, demanda no cubierta y rotación por producto/provincia. Los saldos iniciales de almacenes siguen siendo valores de simulación configurables, no datos económicos reales.


### Panel administrativo de escasez comercial — 4 de diciembre de 2026
- Se añadió `GET /api/admin/market/shortages`, protegido por `WORLD_ADMIN_TOKEN` y la cabecera `x-world-admin-token`.
- Permite filtrar por provincia/localidad y producto; valida que la localidad exista y que el producto pertenezca al catálogo.
- Devuelve líneas de tienda por debajo del umbral de reposición, con nivel `out_of_stock`, `critical` o `low`.
- Para cada línea calcula existencias actuales, umbral, objetivo, cantidad requerida, unidades que ya vienen en camino y déficit aún no cubierto.
- Incluye resumen de líneas con escasez, tiendas sin existencias, líneas críticas, unidades en tránsito y unidades no cubiertas.
- Las entregas en tránsito o recibidas pendientes se descuentan de la demanda no cubierta para evitar duplicar pedidos mientras la mercancía está viajando.
- Es un endpoint de consulta administrativa; no modifica existencias ni crea entregas.

**Validación pendiente:** ejecutar TypeScript y pruebas locales; verificar el endpoint con datos SQLite de varias provincias y contrastar que las entregas activas se asocian a la tienda/producto correcto. El panel es API de backend: todavía falta construir su pantalla visual de administración.


### Transporte físico de reposición comercial — 4 de diciembre de 2026
- Las entregas mayoristas a tiendas ahora requieren un camión o furgón registrado en `public_enterprise_supply_vehicles`, ubicado en el almacén de origen y marcado como disponible.
- Se aceptan vehículos de las empresas de transporte reconocidas, sin ruta de pasajeros asignada, con estado activo, combustible y condición mecánica suficientes.
- La capacidad efectiva de carga es el menor valor entre la capacidad del vehículo y la capacidad logística configurada; un vehículo que no puede cargar todo el envío no se selecciona.
- La entrega guarda `transport_vehicle_id`; la migración es aditiva y conserva las entregas antiguas con ese campo vacío.
- El tiempo de viaje usa el estado operativo del transporte en origen y destino y la condición mecánica del vehículo.
- El viaje consume combustible del inventario de transporte y porcentaje de combustible del vehículo; también suma kilometraje y desgaste mecánico.
- El camión pasa a `in_transit`, llega a la localidad de destino y queda `arrived` mientras espera recepción. Cuando la tienda recibe la mercancía, vuelve a estar disponible; si quedó inoperativo, pasa a mantenimiento.
- La reserva de mercancía, combustible, vehículo y creación de entrega se ejecutan dentro de la misma transacción para evitar descontar mercancía si el camión deja de estar disponible.
- Si no hay camión apto en el origen, el sistema no inventa uno ni despacha: la escasez permanece pendiente.

**Requisitos operativos:** un administrador debe registrar camiones/furgones en la flota y configurarlos como vehículos de abastecimiento por localidad. La asignación automática de camiones a pedidos ya está conectada en el ciclo de reposición; aún falta una pantalla de gestión de esa flota y un tablero visual de rutas/entregas. No se han ejecutado compilación ni pruebas de integración en esta sesión.


### Contabilidad básica de empresas estatales — 4 de diciembre de 2026
- Se añadieron cuentas financieras persistentes por empresa, provincia y localidad mediante `public_enterprise_financial_accounts`.
- Se añadió un libro de movimientos inmutable con clave idempotente: `public_enterprise_financial_movements`. Cada registro conserva tipo, categoría, importe en centavos, saldo posterior, descripción, referencia y fecha.
- Nuevo endpoint administrativo `POST /api/admin/public-enterprises/finance-entry` para registrar ingresos y gastos. Solo admite empresas del catálogo, localidades válidas, importes enteros positivos, categorías compatibles y claves de operación.
- Los gastos no pueden dejar el saldo por debajo de cero. El saldo y el movimiento se actualizan en una única transacción SQLite.
- Repetir la misma clave y los mismos datos devuelve el movimiento anterior sin duplicarlo; reutilizar la clave con datos diferentes devuelve conflicto.
- Nuevo endpoint `GET /api/admin/public-enterprises/finance` para consultar cuentas, ingresos acumulados, gastos, balance neto y los últimos 100 movimientos, con filtros por empresa y localidad.
- Categorías de ingreso iniciales: asignación presupuestaria, ingresos por servicios y ventas. Categorías de gasto: salarios, combustible, repuestos, mantenimiento, logística y costes operativos.
- La contabilidad empieza con saldo cero. Los saldos iniciales deben registrarse como asignaciones presupuestarias explícitas; no se generan fondos automáticamente.

**Limitación importante:** este bloque proporciona libro contable y control de saldo administrativo, pero todavía no descuenta automáticamente nóminas, combustible o repuestos de estas cuentas al ocurrir cada operación. Esa conexión automática será el siguiente trabajo. Tampoco existe todavía una pantalla de contabilidad para administradores.

**Validación pendiente:** ejecutar TypeScript, migraciones SQLite sobre una copia de una base existente y pruebas de concurrencia/idempotencia e insuficiencia de fondos. No se han ejecutado pruebas en esta sesión.


#### Reglas contables aisladas y pruebas unitarias añadidas
- Se extrajeron las reglas puras a `src/public-enterprise-finance.ts`: validación de categorías, importes en centavos y cálculo de saldo sin permitir sobregiros.
- El endpoint contable utiliza ahora esas mismas reglas.
- Se añadió `tests/public-enterprise-finance.test.ts` con casos de categorías incompatibles, importes inválidos, ingresos, gastos, saldo cero y fondos insuficientes.
- Las pruebas están añadidas al repositorio, pero aún no se han ejecutado localmente.


#### Diagnóstico de salud financiera y autonomía de caja
- El informe `GET /api/admin/public-enterprises/finance` ahora incorpora un diagnóstico por cuenta local de empresa.
- Calcula ingresos y gastos de los últimos 30 días, resultado neto, gasto diario promedio y autonomía estimada de caja en días.
- Clasifica cada cuenta como `healthy`, `warning`, `critical` o `inactive`. Una autonomía inferior a 7 días se marca crítica; inferior a 30 días o resultado neto negativo se marca advertencia.
- La clasificación es una señal administrativa y no detiene por sí sola una empresa ni crea dinero. Los datos se calculan únicamente a partir de movimientos contables registrados.
- Se amplió `tests/public-enterprise-finance.test.ts` con escenarios de autonomía, alerta crítica, cuenta sin actividad y métricas inválidas.

**Limitación:** la autonomía usa el gasto medio de los últimos 30 días; no es una predicción avanzada y no incorpora todavía estacionalidad ni gastos futuros contratados. Nóminas, combustible, repuestos y mantenimiento aún requieren integración explícita con este libro contable.


### Preparación para beta — 4 de diciembre de 2026
- Se añadieron dos comprobaciones operativas: `GET /api/health` confirma que el proceso HTTP responde y `GET /api/ready` comprueba la conexión SQLite y las tablas esenciales de cuentas, sesiones, personajes, cartera y teléfono.
- La ruta de disponibilidad devuelve HTTP 503 si la base de datos no responde o falta alguna tabla esencial; no expone credenciales ni datos de jugadores.
- Esta comprobación evita confundir un servidor encendido con una instalación lista para recibir jugadores.

**Estado honesto de beta:** Cuba Drak todavía no debe anunciarse como beta pública. Antes hacen falta, como mínimo:
1. Ejecutar localmente `npm run typecheck`, `npm test` y `npm run build`, corregir todos los fallos y repetir las tres comprobaciones.
2. Probar registro, inicio/cierre de sesión, recuperación ante reinicio y persistencia con una base SQLite nueva y otra ya existente.
3. Probar con varias cuentas simultáneas las compras, transferencias, turnos, salarios, negocios y abastecimiento para detectar duplicados, saldos incorrectos y bloqueos.
4. Revisar la experiencia completa desde el navegador del jugador: móvil, escritorio, navegación, errores y pantallas vacías.
5. Preparar despliegue con HTTPS, `WORLD_ADMIN_TOKEN` aleatorio y privado, copias de seguridad automáticas de SQLite y procedimiento de restauración.
6. Hacer una prueba cerrada con un grupo pequeño, registrar errores y corregir los problemas que impidan jugar antes de ampliar el acceso.

No se ejecutaron pruebas, compilación ni GitHub Actions en este bloque. La ruta `/api/ready` está implementada, pero aún debe verificarse en ejecución local con base de datos real.
