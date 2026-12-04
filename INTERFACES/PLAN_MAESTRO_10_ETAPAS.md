# Plan maestro de implementación: interfaz, simulación y multijugador
## CUBA: SISTEMA — 10 etapas progresivas

**Objetivo:** construir primero un juego funcional mediante interfaces, con un backend autoritativo y persistente. La producción de escenarios 3D queda fuera de estas diez etapas iniciales; se añadirá después únicamente donde aporte valor.  
**Regla:** cada etapa debe terminar con una versión ejecutable, pruebas automáticas y datos persistentes antes de comenzar la siguiente.

---

## Repriorización de desarrollo

El agua y el acueducto siguen siendo sistemas secundarios dentro de la simulación nacional. Se mantienen funcionales y se ampliarán cuando corresponda, pero no deben absorber el desarrollo principal. La prioridad inmediata es cerrar los cimientos del mundo multijugador, la economía de ciudadanos y empresas, el empleo, el transporte y la gestión estatal. Ya se conectaron cadenas productivas iniciales (panadería, taller, ladrillera y carpintería), compra local de materias primas, costos operativos diarios con cobro autónomo y liquidación manual de nóminas privadas. El siguiente bloque económico debe completar contratos salariales y automatización de pagos, impagos/deudas, proveedores y pedidos mayoristas, precios dinámicos, impuestos y contabilidad de empresas estatales antes de dedicar otro bloque grande a los sistemas hidráulicos. La sincronización de jugadores y las transacciones económicas tienen prioridad sobre ampliar detalles hidráulicos.

## Principios de arquitectura

1. El servidor es la autoridad sobre cuentas, personajes, dinero, inventarios, batería, empresas, servicios y resultados.
2. La interfaz nunca inventa resultados: solicita acciones al servidor y representa la respuesta.
3. La simulación del país continúa aunque no haya jugadores conectados.
4. La economía y el estado de cada provincia son compartidos por todos los jugadores y todas las instancias espaciales.
5. La presencia de jugadores es espacial y contextual: el usuario ve a quienes están cerca, no una lista de todos los conectados.
6. El sistema debe poder empezar pequeño y escalar sin cambiar las reglas del juego.
7. Ninguna cifra de capacidad (jugadores por servidor, por zona o por provincia) se considera garantizada hasta medirla con pruebas de carga.

## Arquitectura lógica propuesta

- **Cliente web:** interfaz adaptable, teléfono, HUD, mapa y representación ligera del entorno.
- **API de identidad y juego:** autenticación, perfiles, inventario, teléfono, economía, empresas y operaciones.
- **Servidor de presencia y tiempo real:** conexiones, posición, proximidad, chat contextual, invitaciones y eventos.
- **Coordinador de mundo:** asigna a cada jugador una zona/instancia espacial y permite moverse entre ellas sin separar la economía.
- **Simuladores de provincia:** electricidad, agua, telecomunicaciones, abastecimiento, incidencias y NPC.
- **Base de datos transaccional:** cuentas, dinero, propiedad, inventarios, empresas y estado persistente.
- **Cache/cola de eventos:** presencia efímera, notificaciones, trabajos programados y distribución de cambios.
- **Panel de administración y observabilidad:** métricas, errores, moderación, economía y estado de servidores.

No se debe comenzar con microservicios distribuidos por todas partes. La primera versión puede ser un backend modular bien separado, una base de datos y un servicio de tiempo real. Se separarán procesos cuando las métricas lo justifiquen.

---

# Las 10 etapas

## ETAPA 1 — Base del juego, cuenta y personaje

**Construir**
- Aplicación web inicial y navegación general.
- Registro, inicio/cierre de sesión y recuperación de acceso.
- Perfil persistente y creación de personaje.
- Identificador único de cuenta y personaje.
- Guardado/carga de preferencias y progreso básico.
- Sesiones seguras, expiración y cierre de sesiones.
- API versionada y validación de datos en servidor.

**Interfaz**
- Pantalla de bienvenida e inicio de sesión.
- Creación de personaje.
- Perfil y ajustes básicos.
- Pantalla de carga y errores comprensibles.

**Backend**
- Identidad, cuentas, personajes, sesiones y persistencia.
- Registro de auditoría para cambios sensibles.
- Protección básica contra solicitudes repetidas y manipulación del cliente.

**Prueba de salida**
- Crear cuenta, entrar desde otro dispositivo y recuperar el mismo personaje.
- Recargar o cerrar el navegador no borra el progreso.
- El cliente no puede asignarse dinero ni cambiar identificadores ajenos.

## ETAPA 2 — País, provincias, localidades y navegación

**Construir**
- Catálogo de las 15 provincias y el municipio especial Isla de la Juventud.
- Hasta cinco localidades/destinos iniciales por provincia, editables desde datos.
- Puntos de interés: viviendas, comercios, oficinas, hospitales/servicios ficticios, terminales y aeropuertos.
- Mapa de navegación por niveles: país → provincia → localidad → punto de interés.
- Viajes nacionales con transición corta; objetivo orientativo máximo cercano a 60 segundos.
- Preparación de destinos internacionales futuros sin activar países aún inexistentes.

**Interfaz**
- Mapa nacional, ficha de provincia, selector de localidad y ficha de destino.
- Estado resumido de servicios y avisos provinciales.
- Confirmación de viaje, coste y tiempo estimado.

**Backend**
- Catálogo geográfico con identificadores estables.
- Reglas de viaje, ubicación actual y registro de desplazamientos.
- Validación de destinos, tarifas y requisitos en servidor.

**Prueba de salida**
- Un jugador puede recorrer el catálogo completo, seleccionar destinos válidos y viajar.
- Los destinos se pueden añadir o modificar sin rehacer las pantallas.
- El servidor rechaza destinos inexistentes y viajes no autorizados.

## ETAPA 3 — Teléfono como dispositivo y sistema operativo

**Construir**
- Marco del teléfono, pantalla de bloqueo, inicio, barra de estado, notificaciones, ajustes y navegación entre aplicaciones.
- Fabricantes y modelos ficticios: gama básica, media y alta.
- Especificaciones por modelo: versión del sistema, batería, memoria lógica, aplicaciones compatibles y capacidades.
- Instalación/desbloqueo de aplicaciones según modelo y progreso.
- Contactos y datos de cuenta separados del dispositivo para que cambiar de teléfono no los borre.

**Interfaz**
- Teléfono visualmente reconocible como dispositivo real.
- Escritorio, iconos, panel rápido, ajustes y tienda/catálogo de aplicaciones.
- Mensajes claros cuando una función no está disponible en ese modelo.

**Backend**
- Inventario de dispositivos, propietario, modelo activo, aplicaciones instaladas y ajustes sincronizados.
- Catálogo de modelos controlado por datos.
- Validación de compatibilidad desde servidor.

**Prueba de salida**
- Comprar/cambiar de teléfono conserva cuenta, contactos y progreso.
- Un teléfono básico no puede ejecutar aplicaciones exclusivas de gamas superiores.
- El usuario puede cerrar el teléfono y volver al punto donde estaba.

## ETAPA 4 — Batería, electricidad, cobertura y conectividad

**Construir**
- Batería persistente: consumo en reposo y por pantalla, llamadas, navegación y aplicaciones.
- Carga según potencia y disponibilidad eléctrica del lugar.
- Apagones provinciales y respaldo mediante generadores/baterías.
- Cobertura móvil y calidad de internet como variables distintas de la batería.
- Datos en caché con hora de actualización; no presentar datos antiguos como actuales.
- Estado de ahorro de energía y alertas de batería baja.

**Interfaz**
- Porcentaje de batería, señal, tipo/calidad de conexión y avisos.
- Pantallas de carga y puntos cercanos con electricidad.
- Mensajes diferenciados: sin batería, sin cobertura, sin datos o servidor no disponible.

**Backend**
- Estado y consumo de batería calculados en servidor usando tiempo transcurrido y eventos.
- Estado eléctrico por zona y disponibilidad de puntos de carga.
- Red provincial simulada y reglas de degradación.

**Prueba de salida**
- La batería disminuye aunque el usuario cierre el teléfono o recargue la página.
- Un apagón impide cargar donde no haya respaldo.
- Una batería llena no implica cobertura; tener cobertura no implica energía.
- Al agotarse, las aplicaciones normales se apagan, pero el jugador mantiene movimiento y controles esenciales.

## ETAPA 5 — Comunicación y presencia social

**Construir**
- Contactos, llamadas, SMS y chat.
- Chat privado, contactos, grupos y canales oficiales de avisos.
- Estado de entrega y lectura, bloqueos, silenciamiento y denuncias.
- Comunicación contextual por proximidad cuando se incorpore la presencia espacial.
- Límites anti-spam, moderación y registro de eventos necesarios.
- Alternativas de comunicación de emergencia equilibradas.

**Interfaz**
- Aplicaciones Teléfono, Mensajes y Chat.
- Historial de llamadas, conversaciones, contactos y notificaciones.
- Indicadores de entrega retrasada por conectividad.

**Backend**
- Servicio de mensajería persistente.
- Servicio de llamadas simuladas y consumo de minutos.
- Reglas de conectividad, colas de entrega y moderación.
- Presencia online/offline sin revelar datos privados innecesarios.

**Prueba de salida**
- Dos cuentas distintas pueden comunicarse y recibir notificaciones.
- Mensajes y llamadas respetan minutos, señal, permisos y bloqueos.
- No se puede suplantar a otro usuario ni enviar mensajes ilimitados.

## ETAPA 6 — Banco, inventario y economía personal

**Construir**
- Dinero en efectivo, cuenta bancaria, transferencias y pagos.
- Inventario personal y almacenamiento.
- Compras, ventas y recibos.
- Libro contable inmutable de movimientos; correcciones mediante movimientos compensatorios, no borrando el historial.
- Límites, confirmaciones y prevención de doble gasto.
- Precios y recompensas configurables para pruebas.

**Interfaz**
- Aplicaciones Banco, Billetera e Inventario.
- Saldo, movimientos, transferencias, confirmación de pagos y recibos.
- Historial de operaciones y avisos de seguridad.

**Backend**
- Libro de transacciones autoritativo.
- Operaciones atómicas e idempotentes para evitar pagos duplicados.
- Validación de saldo, propiedad, cantidades y precios.
- Auditoría de todas las operaciones económicas.

**Prueba de salida**
- Dos jugadores pueden realizar una compra real dentro del prototipo.
- Nunca se duplica dinero ni mercancía al repetir una solicitud.
- Un cliente modificado no puede cambiar saldos ni inventarios.

## ETAPA 7 — Empleo, formación y empresas públicas

**Construir**
- Catálogo de empresas públicas ficticias y departamentos.
- Puestos, requisitos, turnos, solicitudes y nóminas.
- Formación inicial breve de 3–4 minutos y cursos avanzados.
- Experiencia, certificados y ascensos.
- Misiones de mantenimiento y reparación con contribuciones verificables.
- NPC que mantienen operaciones básicas cuando no hay trabajadores jugadores.

**Interfaz**
- Aplicaciones Empleo, Estudios y Empresas.
- Ofertas, solicitud, cursos, evaluaciones, turnos, nómina y misiones.
- Ficha de incidencia con ubicación, dificultad, materiales y participantes.

**Backend**
- Motor de empleo, contratos, formación, experiencia y nóminas.
- Motor de misiones con objetivos, acciones válidas y cálculo de contribución.
- Simulación automática de NPC y tareas base.
- Registro del efecto de cada misión en el estado provincial.

**Prueba de salida**
- Un jugador puede formarse, conseguir un puesto, trabajar y cobrar.
- Varios jugadores pueden completar una incidencia y mejorar un indicador provincial.
- La empresa sigue operando con NPC si no hay jugadores conectados.

## ETAPA 8 — Servicios nacionales, mercado y abastecimiento

**Construir**
- Simulación de electricidad, agua, telecomunicaciones y transporte.
- Incidencias dinámicas, mantenimiento automático y deterioro gradual.
- Mercados estatales ficticios, proveedores, almacenes, distribución e importación.
- Precios, stock, pedidos y entregas.
- Efectos de apagones y conectividad sobre comercios y hogares.
- Noticias y alertas provinciales.

**Interfaz**
- Aplicaciones Servicios, Mercado, Noticias y Pedidos.
- Panel provincial con indicadores e historial de incidencias.
- Catálogo, vendedores, cesta, pago, seguimiento de entrega y recibos.

**Backend**
- Simuladores de provincia que avanzan aunque no haya jugadores conectados.
- Inventarios de NPC y cadenas de suministro.
- Generador y resolución de incidencias.
- Motor de precios y pedidos con transacciones seguras.

**Prueba de salida**
- Una avería afecta a la provincia de forma visible.
- El sistema automático mantiene un nivel mínimo de servicio.
- El trabajo de jugadores mejora el servicio y el resultado se ve desde todas las instancias.
- Una compra reduce el stock correcto y genera una entrega rastreable.

## ETAPA 9 — Negocios privados, permisos y protección empresarial

**Construir**
- Solicitud y creación de TCP/MIPYMES y negocios ficticios.
- Negocios digitales primero; locales, almacenes y sucursales cuando se habiliten.
- Proveedores, compras, ventas, inventario y contratación.
- Roles granulares, presupuestos y límites por empleado.
- Aprobación reforzada para retiros, titularidad, transferencias y gastos extraordinarios.
- NPC para tareas rutinarias y automatización progresiva.
- Auditoría y alertas de actividad anómala.

**Interfaz**
- Aplicación Empresa con panel del propietario.
- Empleados, permisos, presupuestos, caja, inventario, proveedores e informes.
- Flujos de aprobación y notificaciones.

**Backend**
- Propiedad empresarial y separación entre fondos personales y empresariales.
- Control de acceso por acción y recurso.
- Presupuestos, doble aprobación y registro auditable.
- Automatización NPC y contratos de trabajo.

**Prueba de salida**
- Un jugador crea y opera un negocio.
- Puede delegar tareas sin entregar el control total.
- Los empleados no pueden retirar fondos ni transferir activos sin permiso explícito.
- Cada operación se puede rastrear hasta su actor y autorización.

## ETAPA 10 — Honradez, bajo mundo, moderación e integración multijugador a escala

**Construir**
- Honradez, reputación legal, reputación del bajo mundo e historial de infracciones.
- Consecuencias proporcionales y mecanismos de recuperación.
- Actividades criminales ficticias, investigación, sanciones y reclamaciones.
- Moderación, reportes, bloqueo y herramientas administrativas.
- Integración completa de todas las aplicaciones y sistemas.
- Pruebas de carga, seguridad, recuperación de fallos y balance económico.
- Preparación de una primera versión pública por etapas.

**Interfaz**
- Perfil de reputación y consecuencias.
- Herramientas de seguridad, reportes y apelaciones.
- Panel de administración separado del cliente normal.
- Estado de servicios y avisos del sistema.

**Backend**
- Reglas de reputación y sanciones.
- Herramientas de moderación y auditoría.
- Métricas, alertas, copias de seguridad y recuperación.
- Pruebas de concurrencia, consistencia y protección contra trampas.

**Prueba de salida**
- Los sistemas principales funcionan integrados sin duplicar datos.
- El mundo sigue funcionando sin jugadores.
- La economía resiste pruebas de concurrencia y reintentos.
- La moderación puede investigar incidentes con registros verificables.
- La capacidad de jugadores se publica solo después de pruebas de carga reales.

---

# Gestión de jugadores: mundo compartido sin salas tradicionales visibles

## La idea recomendada: provincia compartida + zonas de presencia dinámicas

No recomiendo eliminar la separación técnica por completo. Un servidor único con todos los jugadores de Cuba en el mismo proceso sería difícil y caro de escalar. Tampoco recomiendo volver a las antiguas salas fijas que hacen que el jugador sienta que entra en un mundo aislado.

La solución es separar **el mundo lógico** de **la instancia que calcula la presencia**:

- Para el jugador existe una sola provincia compartida, con economía, servicios, empresas, mercado y noticias comunes.
- Técnicamente, cada provincia se divide en sectores espaciales (barrios, manzanas o celdas).
- Los servidores de presencia gestionan qué jugadores están físicamente cerca y qué entidades debe recibir cada cliente.
- El sistema asigna y mueve jugadores entre procesos/instancias de forma transparente según su ubicación y población.
- Las operaciones económicas y el estado provincial no pertenecen a una instancia espacial: se guardan en servicios centrales.

## Cómo se sentiría para el jugador

1. Abre el mapa y elige La Habana.
2. Entra en su barrio; no elige «Sala 1», «Sala 2» ni un número de servidor.
3. Ve jugadores cercanos, NPC, comercios y actividad.
4. Al caminar hacia otra zona, el sistema cambia la instancia técnica sin mostrar una pantalla de selección.
5. Puede encontrarse con amigos mediante invitación, punto de encuentro o navegación hacia su ubicación permitida.
6. Si una zona está muy llena, el sistema puede distribuir a los recién llegados entre sectores vecinos, abrir una copia espacial sincronizada o crear una instancia adicional, sin separar el mercado ni el estado provincial.
7. Los eventos especiales pueden reunir temporalmente a grupos grandes en una zona preparada.

## Qué ve cada jugador: interés por proximidad

No es necesario enviar a cada móvil la posición de miles de usuarios. El servidor entrega:
- Jugadores dentro de un radio de proximidad.
- Jugadores del mismo edificio/local o actividad.
- Amigos y miembros del grupo, si las reglas permiten mostrarlos.
- Eventos y avisos relevantes de la zona.

Se usa un sistema de **interest management**: cada cliente recibe únicamente las entidades cercanas o relevantes. La distancia exacta y la cantidad máxima visible se determinan mediante pruebas de rendimiento.

## Cómo evitar que la ciudad parezca vacía

- NPC ambientales con rutas y horarios para mantener actividad cotidiana.
- NPC funcionales en comercios, empresas, transporte y servicios.
- Indicador de población aproximada por barrio, no una cifra engañosa de jugadores visibles.
- Actividades y eventos locales que concentren jugadores.
- Puntos de encuentro, trabajos cooperativos y establecimientos populares.
- Si hay pocos usuarios conectados, NPC mantienen la sensación de ciudad habitada.
- No mostrar avatares falsos como si fueran jugadores reales. La interfaz debe distinguir jugadores, NPC y actividad simulada.

## Amigos y grupos

- Lista de amigos y estado de conexión.
- Invitación a unirse a una actividad o punto de encuentro.
- Grupo temporal para trabajos, viajes y eventos.
- El coordinador intenta colocar al grupo en el mismo sector/instancia.
- Si no hay capacidad, informa y ofrece esperar o buscar otra zona.
- Las ubicaciones exactas de otros jugadores requieren consentimiento o pertenecer al mismo grupo/actividad.

## Regla importante de consistencia

Dos jugadores pueden estar en instancias espaciales diferentes y aun así:
- Comprar al mismo mercado.
- Trabajar para la misma empresa.
- Consultar el mismo estado eléctrico provincial.
- Participar en la misma economía.
- Recibir el resultado de una incidencia compartida.

Lo que puede ser diferente es la presencia física inmediata: quién aparece caminando a su lado, qué vehículos locales se están simulando y qué eventos espaciales están activos.

## Estrategia de lanzamiento

**Primera prueba:** una provincia, un sector pequeño y un servidor de presencia; economía y datos ya centralizados.  
**Segunda prueba:** varios sectores conectados y cambio de sector transparente.  
**Tercera prueba:** instancias adicionales para sectores concurridos, grupos y puntos de encuentro.  
**Escalado:** añadir procesos de presencia según métricas de CPU, memoria, latencia y usuarios concurrentes.

No fijar ahora «50 salas × 40 jugadores» como arquitectura obligatoria. Esas cifras pueden servir como una hipótesis de capacidad antigua, pero el modelo nuevo se mide por provincia, sector, proximidad y carga real.

---

# Orden real de construcción y entregables

Cada etapa generará:
1. Código ejecutable integrado en el repositorio.
2. Migraciones/versionado de base de datos.
3. Pruebas automáticas del backend.
4. Pruebas de interfaz y flujo de usuario.
5. Datos de demostración reiniciables.
6. Informe breve con lo terminado, lo probado y lo pendiente.

No se marcará una etapa como completada por tener solamente pantallas. Debe funcionar el recorrido completo: acción del usuario → validación del servidor → cambio persistente → respuesta visible en la interfaz.

**Primera meta jugable:** completar las etapas 1–4 con dos cuentas de prueba, teléfono básico y medio, batería persistente, mapa nacional y apagón simulado. Después se añade comunicación, economía, empleo y el resto de la sociedad.


---

## Prioridad revisada: país y servicios públicos antes de ampliar negocios privados

La siguiente fase de trabajo debe completar las dependencias nacionales antes de añadir más funciones de comercio privado:

1. **Electricidad:** configurar capacidad de generación por central/unidad, combustible, averías, mantenimientos, despacho por provincias, prioridades de circuitos, rotaciones, respaldo y restauración.
2. **Telecomunicaciones:** mantener cobertura, índice nacional, calidad por provincia, latencia, colas de transmisión y degradación cuando falla la electricidad.
3. **Empresas públicas:** cada servicio estatal debe tener capacidad operativa calculada desde electricidad, telecomunicaciones, plantilla, combustible, repuestos y mantenimiento. Sus fallos han de afectar a lo que los jugadores pueden hacer.
4. **Vivienda:** residencia principal, dirección, propietario/inquilino, contratos, consumo eléctrico/agua, facturas, contadores, averías domésticas y mudanzas.
5. **Servicios urbanos:** agua, saneamiento, recogida de residuos, alumbrado, abastecimiento y mantenimiento de barrios.
6. **Trabajo público:** los empleados reparan incidencias verificables y cambian las métricas de servicio; los NPC cubren guardias esenciales si no hay jugadores.

**Regla de datos:** usar fuentes reales para el contexto nacional y provincial cuando estén disponibles, conservar fecha, fuente, muestra y limitaciones, y no inventar asignación de energía, señal o cortes para un barrio. Los valores locales que no publique una fuente se etiquetan como parámetros de simulación y se administran como tales. Las provincias deben compararse consigo mismas en el tiempo cuando las fuentes no usan la misma hora de corte.

**Regla de alcance:** la expansión de empresas privadas queda pausada hasta completar este bloque nacional.


## Avance técnico: acueducto sectorizado y brigadas

La etapa 4 ya dispone de depósitos secundarios, estaciones de bombeo por barrio, respaldo eléctrico, pérdidas por fugas, topología de tuberías y reparto multipunto con liquidación persistente. Las averías de tramos, válvulas, bombas y fuentes abren órdenes vinculadas a la Empresa de Acueductos; al completar el trabajo se restaura la configuración anterior del activo.

Se integró el despacho autónomo de brigadas NPC para las empresas públicas: prioriza averías, respeta el turno y la capacidad operativa, guarda las asignaciones y la hora estimada de llegada, espera hasta que la brigada esté en el lugar y consume combustible/repuestos solo por trabajo acreditado. El panel Empleo recibe el estado de la asignación.

Se conectó una primera logística de almacenes públicos a la flota real del juego: el reabastecimiento se activa por umbral, reserva excedentes en el origen, asigna conductor NPC y camión/furgón registrado, descuenta la carga al salir, consume combustible y desgaste del vehículo, conserva la entrega en tránsito y acredita el stock al llegar. Los camiones quedan ubicados en el destino y esperan descarga si el almacén no tiene capacidad libre. El ETA usa capacidad operativa provincial y condición del vehículo; no representa GPS ni tráfico reales.

Siguiente prioridad: añadir cisternas y distribución de agua en vehículos especializados, ampliar el catálogo de materiales y rutas de retorno entre almacenes, completar los paneles administrativos visuales de flota/almacenes (ya existe el formulario inicial para crear camiones y consultar entregas) y profundizar el registro histórico/telemetría por sector. Se añadieron pruebas unitarias para el cálculo de demora/combustible, pero no se ejecutaron en esta sesión; tampoco se ejecutó typecheck ni GitHub Actions. Mantener Actions en pausa mientras la cuota esté limitada.
