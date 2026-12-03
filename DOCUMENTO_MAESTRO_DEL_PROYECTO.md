# Cuba Drak
## Documento maestro de concepto y visión del proyecto

**Estado:** Documento fundacional — versión 1.0  
**Tipo de proyecto:** videojuego multijugador 3D para navegador  
**Nombre del videojuego:** Cuba Drak  
**Repositorio:** https://github.com/Alejandrokiriatos/CUBA-SISTEMA

> Este documento recoge la visión, las mecánicas y las decisiones conceptuales acordadas hasta ahora. Es la referencia principal para diseñar, planificar y desarrollar el juego. Las decisiones marcadas como «por definir» no deben tratarse como especificaciones cerradas.

---

# 1. Visión general

CUBA: SISTEMA será un videojuego multijugador 3D ambientado en una versión ficticia, contemporánea y reconocible de Cuba. No pretende ser un simulador de vida convencional ni una copia de otros juegos existentes. Su identidad será la simulación de una sociedad y una economía interdependientes, donde las infraestructuras, las empresas, los servicios y los negocios siguen funcionando aunque haya pocos jugadores conectados.

El país debe funcionar desde el primer día gracias a sistemas automáticos y personajes no jugadores (NPC). Los jugadores no son imprescindibles para que el mundo exista: son quienes pueden mejorar su funcionamiento, reducir sus problemas, crear oportunidades y transformar la economía.

La experiencia debe combinar:
- Exploración de un mundo 3D dividido en provincias.
- Multijugador distribuido en salas.
- Trabajos, formación y ascensos profesionales.
- Gestión de empresas públicas y privadas.
- Economía compartida entre provincias y salas.
- Servicios públicos con calidad variable y problemas dinámicos.
- MIPYMES, TCP, comercios, distribución e importación.
- Un teléfono virtual que centraliza gran parte de la vida del jugador.
- Sistema de honradez, reputación y actividades del bajo mundo.
- Progresión exigente al principio, pero satisfactoria y más rápida cuando el jugador consigue estabilidad.

La intención es que los jugadores creen historias a través de sus decisiones y de las consecuencias que estas producen en el mundo.

# 2. Ambientación, identidad y marcas

El juego estará inspirado en la vida cotidiana, la geografía, los servicios y las dinámicas económicas cubanas. Podrá utilizar provincias reales como referencia geográfica y cultural, pero las empresas, marcas, instituciones comerciales y nombres corporativos del universo del juego serán ficticios.

No se deben copiar logotipos, identidades visuales, nombres comerciales ni materiales protegidos de empresas reales. Tampoco se debe depender de nombres deliberadamente casi idénticos para intentar evitar responsabilidades. La dirección creativa será crear marcas originales que comuniquen claramente su función y recuerden al contexto cubano sin confundirse con entidades reales.

Ejemplos de categorías ficticias:
- Empresa nacional de energía y distribución eléctrica.
- Operador nacional de telecomunicaciones.
- Empresa provincial de agua y saneamiento.
- Empresa de transporte.
- Red estatal de mercados y abastecimiento.
- Empresas agrícolas, industriales y de distribución.

Los nombres definitivos se decidirán en una fase de identidad y revisión legal.

# 3. El país y las provincias

El mundo estará dividido en provincias conectadas. Cada provincia tendrá su propio mapa jugable y sus propias condiciones de infraestructura, economía, incidencias, empresas y actividad.

Se contemplan como referencia las provincias cubanas, desde La Habana hasta las provincias orientales. El lanzamiento no necesita incluirlas todas: se podrá empezar con una provincia y ampliar el mundo progresivamente.

Cada provincia podrá incluir:
- Barrios y zonas residenciales.
- Viviendas y espacios comunitarios.
- Oficinas de empresas públicas.
- Instalaciones técnicas y centros de mantenimiento.
- Mercados estatales.
- Comercios privados y locales de MIPYMES.
- Almacenes, centros de distribución y talleres.
- Centros educativos y lugares de formación.
- Estaciones de transporte y puntos de conexión entre provincias.

Los mapas deben sentirse suficientemente amplios para albergar estas actividades, pero no necesitan reproducir a escala real cada kilómetro de la geografía cubana. Se priorizará la densidad jugable y la utilidad de cada zona.

## 3.1 Viajes entre provincias

Las provincias estarán conectadas mediante un sistema de transporte y viajes rápidos. El desplazamiento no debe reproducir los tiempos reales de carretera: un viaje largo entre provincias deberá durar como máximo alrededor de 60 segundos, según el trayecto y el diseño definitivo.

El viaje puede representar un servicio de transporte, una animación o una transición entre mapas. El jugador no debe quedarse esperando durante largos periodos.

## 3.2 Estado provincial

Cada provincia tendrá indicadores que reflejen su situación:
- Electricidad disponible y continuidad del servicio.
- Agua y frecuencia de suministro.
- Cobertura, velocidad y estabilidad de internet.
- Transporte disponible.
- Abastecimiento y disponibilidad de productos.
- Capacidad de respuesta de las empresas.
- Actividad económica y empleo.

Estos indicadores serán compartidos por todas las salas de una misma provincia. Una mejora o deterioro provincial debe reflejarse para todos los jugadores, independientemente de la sala en la que estén.

# 4. Arquitectura multijugador: provincias, salas y espacios privados

La población de una provincia no debe concentrarse en una única sala. Cada provincia tendrá varias salas que alojan copias del mismo mapa.

Ejemplo conceptual para La Habana:
- Hasta 50 salas.
- Hasta 40 jugadores por sala.
- Capacidad teórica total: 2.000 jugadores distribuidos.

Las cifras son objetivos iniciales de diseño, no garantías de capacidad técnica. Deberán validarse mediante pruebas de carga y podrán ajustarse.

## 4.1 Qué comparte cada sala

Las salas tendrán jugadores y simulación espacial independientes, pero estarán conectadas a servicios comunes. No tendrán economías aisladas.

Datos compartidos:
- Cuentas, personajes e identidad.
- Dinero, bancos y transacciones.
- Empresas, propiedad y contratos.
- Inventarios comerciales y pedidos.
- Precios y mercado.
- Empleos, salarios y permisos.
- Estado de los servicios provinciales.
- Incidencias y resultados de las misiones.
- Comunicaciones y datos del teléfono.

Los objetos y acciones locales del mapa deberán sincronizarse con las reglas necesarias para evitar duplicaciones, pérdidas o inconsistencias.

## 4.2 Cambio de sala y juego con amigos

El jugador podrá:
- Cambiar de sala desde el teléfono o un punto habilitado.
- Invitar a amigos a su sala.
- Unirse a una sala de amigos si hay espacio.
- Participar en eventos o misiones que reúnan jugadores en una sala determinada.

La mala conectividad puede degradar algunas funciones, pero no debe bloquear por completo la comunicación mínima ni impedir que el jugador siga usando el juego.

## 4.3 Casas y espacios privados

Cada jugador comenzará en una vivienda humilde. Las casas podrán funcionar como instancias privadas cargadas cuando el propietario o sus invitados entren. No es necesario mantener todas las casas activas en memoria ni descargar una aplicación independiente por vivienda.

El servidor guardará el estado persistente de la vivienda, sus objetos, mejoras e inventario. El cliente descargará o cargará los recursos necesarios.

# 5. El país funciona incluso sin jugadores

Esta es una regla fundamental del diseño.

Desde el lanzamiento, todas las empresas y servicios esenciales tendrán una simulación automática gestionada por el juego y por NPC. Por tanto, aunque haya solamente tres jugadores conectados, habrá electricidad, agua, telecomunicaciones, transporte, mercados y abastecimiento.

Sin embargo, el servicio inicial será deficiente, irregular o limitado, de acuerdo con el contexto ficticio del juego. No se debe impedir la experiencia básica ni hacer que el mundo resulte imposible de jugar.

## 5.1 Servicio base y mejora por jugadores

Cada servicio tendrá dos capas:

**Capa automática**
- Mantiene la operación mínima.
- Atiende incidencias mediante NPC y procesos del juego.
- Garantiza que el servicio no desaparezca por falta de jugadores.
- Puede resolver problemas lentamente y con recursos limitados.

**Capa de trabajo de jugadores**
- Atiende incidencias y tareas.
- Repara instalaciones.
- Transporta materiales.
- Mejora capacidad y mantenimiento.
- Reduce tiempos de interrupción.
- Puede aumentar la calidad y estabilidad del servicio.

La actividad de los jugadores debe producir mejoras medibles y compartidas. Si los jugadores dejan de trabajar, el servicio puede deteriorarse gradualmente, pero no debe colapsar de forma que destruya la jugabilidad.

## 5.2 Apagones y electricidad

La electricidad será un sistema central de la simulación. La provincia puede empezar con afectaciones frecuentes y prolongadas. Los valores exactos —por ejemplo, 10 o 20 horas de afectación diaria en una situación inicial extrema— son parámetros de balance que se probarán, no cifras fijas ya aprobadas.

Los apagones pueden afectar:
- Producción de cafeterías y restaurantes.
- Refrigeración y conservación de mercancías.
- Almacenes y fábricas.
- Comercios que dependen de equipos eléctricos.
- Antenas y equipos de telecomunicaciones.
- Viviendas y servicios.

Los generadores, baterías y otras soluciones de respaldo pueden ofrecer ventajas, con costes de combustible, mantenimiento o inversión.

## 5.3 Agua

El suministro de agua tendrá disponibilidad variable. Las averías, la energía, los depósitos, las bombas, los recursos y el trabajo de mantenimiento pueden influir en el servicio.

Los jugadores podrán reportar incidencias, transportar materiales, reparar equipos y contribuir a recuperar el suministro.

## 5.4 Telecomunicaciones

La conectividad podrá variar por provincia y zona. Las averías, la capacidad de la red, el mantenimiento, la energía y el número de usuarios podrán influir en la calidad.

El servicio de comunicación mínimo deberá mantenerse siempre que sea posible para evitar que el jugador quede incomunicado por completo.

# 6. Empresas públicas y trabajo cooperativo

Las empresas públicas ficticias serán organizaciones funcionales, no simples decorados. Cada una tendrá departamentos, instalaciones, trabajadores, vehículos, materiales, presupuestos, incidencias, turnos y objetivos.

Ejemplos:
- Energía eléctrica.
- Telecomunicaciones.
- Agua y saneamiento.
- Transporte.
- Agricultura.
- Producción industrial.
- Abastecimiento y distribución.

Las empresas tendrán una estructura organizativa que podrá incluir dirección nacional y oficinas provinciales controladas por sistemas del juego. La administración general y las políticas estructurales estarán controladas por el juego; los jugadores mejorarán la operación mediante su trabajo y gestión de departamentos. No se establece como requisito que los jugadores gobiernen el país.

## 6.1 Incidencias y misiones dinámicas

Una avería o déficit podrá generar una incidencia:
1. El sistema detecta o recibe un reporte.
2. La incidencia se registra en la provincia.
3. La empresa correspondiente recibe una orden de trabajo.
4. Se publica una misión para trabajadores cualificados.
5. Los jugadores aceptan o forman un equipo.
6. La empresa puede proporcionar transporte, herramientas y materiales según las reglas.
7. Los jugadores viajan al lugar de la incidencia.
8. Realizan tareas de diagnóstico, reparación, instalación o transporte.
9. El sistema valida el trabajo.
10. El servicio provincial mejora y el resultado se refleja en todas las salas.

Ejemplo: una zona de Matanzas pierde conectividad. La empresa de telecomunicaciones genera una incidencia, organiza el transporte y publica una misión. Los técnicos jugadores se desplazan, reparan el equipo y recuperan el servicio.

## 6.2 Trabajo en equipo y duración

Cuantos más trabajadores válidos participen, más rápido podrá resolverse una incidencia, hasta alcanzar un límite de eficiencia. El diseño debe evitar que añadir jugadores multiplique la velocidad de forma ilimitada.

Ejemplo ilustrativo planteado:
- Un equipo de 10 trabajadores podría resolver una tarea en aproximadamente 1 minuto.
- Un equipo de 4 trabajadores podría tardar alrededor de 15 minutos.

Estos tiempos son ejemplos de intención, no una fórmula final. La duración real dependerá del tipo de avería, la dificultad, las herramientas, la especialización, la coordinación, los materiales y la contribución efectiva de cada trabajador.

No bastará con permanecer cerca de la misión: cada jugador deberá aportar acciones útiles. Deben existir mecanismos contra jugadores inactivos, duplicación de recompensas y explotación de misiones.

## 6.3 Progresión del servicio

El resultado de las misiones afectará indicadores provinciales y nacionales. Las mejoras deben ser graduales, persistentes y visibles para todos los jugadores de la provincia.

# 7. El teléfono: centro de operaciones del jugador

El teléfono virtual será una de las interfaces principales del juego. Gran parte de la gestión se realizará desde él, mientras que los trabajos físicos y algunas gestiones requerirán desplazarse por el mapa.

Aplicaciones posibles:
- Llamadas.
- Mensajes SMS.
- Contactos.
- Mercado y compras.
- Pedidos a domicilio.
- Banco y pagos.
- Empleo y misiones.
- Empresas y administración.
- Estudios y formación.
- Noticias y avisos provinciales.
- Mapas, viajes y salas.
- Inventario y servicios.

## 7.1 Minutos, SMS y megas

El teléfono tendrá recursos diferenciados:
- Minutos disponibles para llamadas.
- Mensajes SMS disponibles.
- Megabytes o datos para aplicaciones y navegación.

Los jugadores podrán comprar paquetes. El precio deberá sentirse elevado en relación con el sueldo inicial y la cantidad incluida, para reflejar una economía exigente, pero debe seguir siendo accesible para un jugador nuevo. El balance no debe convertir el teléfono en una barrera que impida jugar.

## 7.2 Calidad de conexión

La calidad de telecomunicaciones puede afectar:
- Velocidad de carga de aplicaciones.
- Entrega de mensajes.
- Calidad o disponibilidad de llamadas.
- Acceso al mercado y a servicios digitales.
- Actualización de información.

Se debe mantener una comunicación básica de emergencia para que el jugador pueda recibir información esencial y seguir participando.

# 8. Economía nacional y mercado

La economía será compartida entre provincias y salas. Las transacciones deben tener una fuente de verdad central, con validación en servidor.

El sistema económico contemplará:
- Dinero y cuentas bancarias.
- Salarios y pagos.
- Compras y ventas.
- Impuestos o tasas ficticias, si se incorporan.
- Inventarios y almacenes.
- Transporte y distribución.
- Importación y proveedores.
- Precios y disponibilidad.
- Costes de energía, agua, datos y mantenimiento.

## 8.1 Mercados estatales y negocios privados

Los mercados estatales del universo ficticio ofrecerán un servicio de base, pero podrán tener:
- Precios relativamente altos.
- Inventario limitado.
- Reposición irregular.
- Menor variedad o disponibilidad.

Los negocios privados de jugadores podrán competir con mejores precios, calidad, variedad, horarios o entregas. No se debe garantizar que siempre sean más baratos: su precio dependerá de proveedores, costes, escasez, transporte y decisiones empresariales.

## 8.2 Cadena de abastecimiento

Ejemplo de cadena:
**Proveedor o importador → distribuidor → almacén o MIPYME → ciudadano.**

Cada eslabón puede ser operado por jugadores o NPC. La falta de un eslabón puede afectar a los demás y generar oportunidades económicas.

## 8.3 Compras y entregas a domicilio

El jugador podrá comprar ciertos productos desde el teléfono y solicitar entrega a domicilio. La entrega dependerá de inventario, distancia, transporte, disponibilidad de repartidores y estado de los servicios.

No todos los productos ni trámites tendrán que poder resolverse digitalmente: algunas actividades requerirán visitar oficinas, instalaciones, almacenes o establecimientos.

# 9. MIPYMES, TCP y negocios privados

Abrir un negocio debe ser difícil, pero no frustrante. No cualquiera debe poder abrir cualquier empresa al comenzar. La creación de un negocio requerirá una combinación de:
- Capital.
- Requisitos o permisos ficticios.
- Experiencia.
- Actividad o formación pertinente, cuando corresponda.
- Capacidad operativa.
- Acceso a proveedores o inventario.

La dificultad inicial hará que conseguir el primer negocio sea un logro. Una vez que el jugador haya construido una base, la progresión debe sentirse más rápida y satisfactoria. El objetivo es evitar tanto la riqueza instantánea como una rutina excesivamente lenta.

## 9.1 Tipos de negocio

Podrán existir:
- Trabajadores por cuenta propia (TCP) o equivalentes ficticios.
- Pequeños negocios.
- MIPYMES.
- Empresas de mayor tamaño.
- Importadoras y distribuidoras.
- Cafeterías, restaurantes y comercios.
- Servicios profesionales y técnicos.

Las categorías y requisitos definitivos se diseñarán durante el balance económico.

## 9.2 Empresas digitales y físicas

Un negocio podrá comenzar como una operación principalmente digital, administrada desde el teléfono, sin necesitar inmediatamente un local físico.

Más adelante podrá adquirir o alquilar:
- Local comercial.
- Almacén.
- Taller.
- Oficina.
- Sucursal.
- Instalaciones de producción.

Una empresa puede combinar gestión digital con instalaciones físicas. Los establecimientos físicos aportarán capacidad, presencia, almacenamiento, producción o atención presencial, pero tendrán costes y necesidades de mantenimiento.

## 9.3 Crecimiento empresarial

Progresión orientativa:
1. El propietario realiza personalmente casi todas las tareas.
2. Consigue proveedores y estabiliza el inventario.
3. Contrata trabajadores jugadores.
4. Delega funciones con permisos limitados.
5. Incorpora NPC para tareas rutinarias.
6. Automatiza procesos e invierte en infraestructura.
7. Amplía capacidad, locales o sucursales.
8. Puede solicitar autorización para crear una empresa de mayor tamaño.

La automatización debe ahorrar tiempo, pero no ser necesariamente tan productiva como un equipo humano especializado. Los NPC serán una alternativa útil y más sencilla de gestionar; los jugadores aportarán flexibilidad, productividad y valor social.

# 10. Protección de empresas y prevención de abusos

El propietario nunca deberá tener que entregar control absoluto de su negocio a un empleado para que pueda trabajar.

El sistema utilizará permisos granulares por persona y puesto.

Ejemplos de permisos:
- Consultar inventario.
- Recibir mercancía.
- Preparar pedidos.
- Comprar dentro de un presupuesto.
- Modificar precios dentro de límites.
- Gestionar turnos.
- Contratar personal si está autorizado.
- Consultar informes.
- Realizar pagos autorizados.

Acciones sensibles que deben poder reservarse al propietario o requerir autorización adicional:
- Retirar fondos.
- Transferir activos de la empresa.
- Cambiar la titularidad.
- Cerrar el negocio.
- Superar presupuestos.
- Cambiar límites de precios.
- Contratar gastos extraordinarios.

## 10.1 Controles obligatorios

- Presupuestos por empleado, departamento y periodo.
- Límites de compra y gasto.
- Rangos de precios configurables.
- Doble aprobación para operaciones sensibles.
- Registro de auditoría de cada operación.
- Historial de inventario y movimientos.
- Revocación inmediata de permisos.
- Alertas ante actividad anómala.
- Separación entre dinero personal y dinero empresarial.

El sistema debe proteger frente a errores, abuso de permisos y fraude entre jugadores. No debe prometer una protección absoluta: las reglas, registros y mecanismos de reclamación deben permitir investigar y resolver conflictos.

# 11. Formación, profesiones y ascensos

El jugador podrá acceder a una empresa mediante una formación básica breve, de aproximadamente 3 o 4 minutos. Esta formación permitirá desempeñar tareas iniciales y sencillas.

Ejemplo:
- El jugador solicita trabajar en la empresa eléctrica.
- Completa una introducción breve.
- Responde preguntas sencillas de selección múltiple (A, B o C).
- Aprende las normas básicas de seguridad y el funcionamiento de la tarea.
- Puede comenzar en un puesto inicial.

La formación básica no debe convertirse en un examen difícil ni bloquear innecesariamente la entrada al trabajo.

## 11.1 Ascensos y especialización

Para obtener puestos superiores se requerirá formación adicional, experiencia y desempeño:
- Cursos y módulos más avanzados.
- Pruebas de conocimiento.
- Prácticas o misiones supervisadas.
- Historial de trabajo.
- Responsabilidad y especialización.

El ritmo deseado es que un jugador dedicado pueda conseguir aproximadamente un ascenso diario, y en algunos casos dos o tres puestos en un día con esfuerzo considerable. Es un objetivo de balance, no una garantía universal. La progresión no debe exigir una semana de espera pasiva por cada ascenso.

Las profesiones podrán tener rutas y especialidades distintas. Por ejemplo, en telecomunicaciones habrá tareas iniciales y especializaciones técnicas de mayor responsabilidad.

# 12. Progresión general y ritmo de juego

La curva de progresión debe seguir esta filosofía:

**Inicio exigente, avance posterior más ágil.**

Al comenzar:
- El jugador tiene una vivienda humilde.
- Dispone de poco dinero.
- Tiene acceso a servicios básicos y trabajos iniciales.
- Debe aprender, trabajar, ahorrar y construir reputación.
- Los primeros permisos y negocios requieren esfuerzo.

Cuando alcanza estabilidad:
- Puede acceder a mejores puestos.
- Aumenta sus ingresos.
- Puede delegar tareas.
- Puede abrir o ampliar negocios.
- Puede invertir en automatización.
- Puede crecer hacia empresas de mayor tamaño.

El juego debe ofrecer oportunidades y objetivos intermedios para evitar que el jugador se estanque o se frustre. Los impulsos de progreso deben surgir de actividades, encargos, eventos o logros jugables, no de regalar dinero sin justificación.

No se busca que un jugador se convierta en multimillonario de un día para otro, pero tampoco que necesite semanas de repetición para notar un avance.

# 13. Honradez, reputación y bajo mundo

Existirá un sistema de honradez que registre la conducta del jugador y sus consecuencias. También habrá un rol o conjunto de actividades del bajo mundo, incluyendo delitos ficticios y actividades ilegales dentro del universo del juego.

Este sistema deberá distinguir conceptos:
- **Honradez:** indicador de conducta e integridad.
- **Reputación legal:** confianza de empresas, empleadores y ciudadanos.
- **Reputación del bajo mundo:** reconocimiento dentro de redes criminales ficticias.
- **Historial de infracciones:** registro de acciones detectadas y sanciones del juego.

Las acciones tendrán consecuencias y oportunidades diferentes. Una conducta ilegal puede cerrar puertas en empleos o contratos legales y abrir otras relaciones dentro del bajo mundo. El jugador no debe quedar condenado permanentemente por un error menor: se diseñarán consecuencias proporcionales y vías de recuperación cuando corresponda.

La policía, la investigación, la justicia y las sanciones son sistemas pendientes de diseño detallado. Las actividades ilegales serán mecánicas ficticias de videojuego, no instrucciones para cometer delitos reales.

# 14. Política y administración del país

El país y sus instituciones deben funcionar normalmente bajo la simulación del juego. La estructura nacional, las reglas generales y las políticas de base estarán controladas por sistemas del juego y NPC.

Los jugadores no necesitan convertirse en gobernantes para mejorar el país. Su influencia principal será operativa y económica:
- Trabajar en empresas.
- Resolver incidencias.
- Mejorar servicios.
- Crear negocios.
- Producir y distribuir bienes.
- Contratar y formar trabajadores.
- Invertir y automatizar.

Podrán existir responsables de departamentos o puestos de dirección operativa para jugadores, con autoridad limitada y controles. No se ha decidido que los jugadores controlen el gobierno nacional.

# 15. Diseño de experiencia y presentación

La dirección visual acordada inicialmente es:
- Mundo 3D estilizado con buen nivel de detalle.
- Cámara isométrica como primera propuesta.
- Interfaz clara y adaptada a la gestión.
- Ambientación reconocible de Cuba contemporánea ficticia.
- Mapas con zonas urbanas, residenciales, comerciales e industriales.
- Teléfono como interfaz central, sin sustituir la exploración física.

La plataforma objetivo es el navegador web, sin exigir una instalación tradicional. El rendimiento en equipos modestos y conexiones variables será una prioridad.

## 15.1 Primera sala de referencia: La Habana

Se ha ampliado la escena 3D navegable en prototipo-habana/index.html, manteniendo el estilo gráfico 3D estilizado y la cámara de recorrido en primera persona. El barrio se reorganizó en siete avenidas paralelas y seis calles transversales, separadas por 50 unidades. La cuadrícula forma 30 manzanas, cada una con dos hileras de cinco edificios: **300 edificios generados**.

La avenida central es más ancha y tiene doble señalización central. Las vías secundarias poseen variaciones sutiles de pavimento y marcas. Las aceras y los bordillos se generan por tramos para que se interrumpan antes de las intersecciones; las esquinas se conectan con superficies peatonales propias. El objetivo es que ninguna acera atraviese el centro de otra calzada.

La planta baja utiliza cinco variantes de entrada: escaparate comercial, portal residencial, galería sombreada, taller/almacén y pequeño negocio familiar. Se añadieron diferencias de puertas, rejas, escalones, marquesinas y números de vivienda, además de una plazoleta vecinal con fuente, bancos y vegetación. Esto busca que el conjunto tenga identidad de barrio y no parezca una repetición de la misma calle.

Hay 60 peatones ambientales. Cada uno recorre un circuito cerrado por las aceras de su manzana y cambia de dirección al llegar a las esquinas. Son recorridos predefinidos para dar vida a la escena, no IA de navegación ni NPC interactivos.

El recorrido en primera persona conserva WASD y ratón en PC, joystick y gesto táctil en móvil, velocidad de carrera y bloqueo básico frente a edificios. Sigue moviendo una cámara a altura humana: todavía no representa a un avatar visible ni equivale al controlador definitivo del jugador.

La comprobación técnica realizada después de estos cambios es de sintaxis JavaScript y de presencia de los nuevos sistemas en el archivo. **Todavía no se ha hecho una inspección visual real en navegador ni se han medido los FPS**, por lo que la geometría, los cruces y el rendimiento deberán revisarse al abrir la nueva versión.

La guía SALAS/PLANTILLA_VISUAL_DE_SALAS.md recoge la dirección visual actualizada y los criterios para distinguir los barrios y provincias.

**Importante:** sigue siendo una maqueta visual local, no un mapa multijugador. Faltan avatar y animaciones definitivos, IA, interiores interactivos, sincronización, economía y validación de rendimiento en dispositivos reales. Los datos de sala de la interfaz son ilustrativos.

El estilo exacto, la cámara definitiva, el nivel de realismo y los requisitos de dispositivos deberán validarse con prototipos.

## 15.2 Dirección visual de la interfaz móvil — nueva referencia aprobada

La referencia HTML compartida el 2 de diciembre de 2026 establece una dirección visual más concreta para la interfaz del teléfono y las pantallas de juego. Esta dirección se aplica al menú, al HUD, a los formularios y a los módulos internos; no implica copiar marcas o interfaces propietarias.

Principios visuales:
- Prioridad al formato vertical de teléfono, con navegación táctil y controles grandes.
- Identidad caribeña luminosa: cielo azul, colores vivos y superficies claras.
- Paleta de acento: naranja, verde, azul, morado y amarillo.
- Contornos oscuros marcados, esquinas redondeadas, sombras inferiores y efecto de botón presionado para simular volumen 3D.
- Iconos grandes y fáciles de reconocer; tarjetas de acceso para las aplicaciones y los sistemas del juego.
- Jerarquía clara entre identidad del ciudadano, saldo real, actividad, acceso al mapa y aplicaciones.
- Barra inferior corta para las secciones frecuentes; un centro secundario reúne los demás sistemas.
- Tipografía redondeada y amigable, manteniendo legibilidad y tamaños táctiles.
- El mismo lenguaje se conserva en Inicio, Mapa, Teléfono, Chat, Transporte, Mercado, Empleo, Empresas, Economía y Perfil.

Regla funcional: ningún número del HUD (saldo, batería, presencia, conectividad o progresión) se inventa en el cliente. Debe proceder del servidor o mostrarse como no disponible hasta que exista el sistema persistente correspondiente. La referencia visual incluye nivel y experiencia, pero estos indicadores no se mostrarán como progreso real hasta que se implemente y persista su mecánica.

Esta capa es una interfaz 2D con apariencia arcade/cartoon. No sustituye ni da por construido el mundo 3D, los modelos, las animaciones o la sincronización espacial multijugador; esos sistemas conservan su propio plan técnico.

# 16. Arquitectura técnica: hipótesis inicial, no decisión cerrada

Tecnologías consideradas:
- Three.js para renderizado 3D en navegador.
- Rapier para física y colisiones.
- WebSockets para comunicación en tiempo real.
- Servicios de backend para identidad, economía, empresas, inventarios y persistencia.
- Base de datos central para el estado compartido.
- Servidores de salas para el estado espacial y los jugadores conectados.

Estas tecnologías son candidatas, no una elección irrevocable. Antes de implementar se hará una prueba técnica comparativa y se comprobarán costes, escalabilidad, compatibilidad, rendimiento y facilidad de mantenimiento.

## 16.1 Separación de responsabilidades

**Cliente web**
- Renderizado 3D.
- Interfaz y teléfono.
- Controles del jugador.
- Presentación del estado recibido del servidor.

**Servidor de salas**
- Posición y movimiento.
- Interacciones espaciales.
- Jugadores presentes en cada instancia.
- Eventos locales del mapa.

**Servicios centrales**
- Cuentas e identidad.
- Economía y transacciones.
- Empresas, contratos y permisos.
- Inventarios y mercado.
- Estado provincial.
- Misiones y resultados.
- Comunicaciones y datos del teléfono.

**Persistencia**
- Guardado de personajes y viviendas.
- Dinero e historial de transacciones.
- Empresas, permisos y contratos.
- Inventarios.
- Estado de infraestructura y progreso provincial.

El servidor será la autoridad para operaciones económicas y sensibles. El cliente nunca podrá decidir por sí solo cuánto dinero tiene, qué objetos posee o si una transacción es válida.

# 17. Reglas de diseño que no debemos romper

1. El país debe funcionar aunque no haya jugadores trabajando.
2. Los jugadores mejoran los servicios; no son la única razón por la que existen.
3. Todas las salas de una provincia comparten su estado económico y de infraestructura.
4. Ninguna sala debe duplicar dinero, mercancía o recompensas.
5. Las operaciones económicas importantes se validan en el servidor.
6. La comunicación mínima debe sobrevivir a las malas condiciones de red del juego.
7. El inicio debe ser exigente, pero no frustrante.
8. La progresión debe acelerarse cuando el jugador alcanza estabilidad.
9. Abrir una empresa debe ser un logro, no un regalo inicial.
10. Delegar trabajo no debe exigir entregar el control total del negocio.
11. El trabajo cooperativo debe producir consecuencias visibles y persistentes.
12. Las mecánicas deben poder funcionar con pocos jugadores y escalar gradualmente.
13. No se implementarán marcas reales ni copias de identidades corporativas.
14. Las cifras de balance se probarán; los ejemplos conversados no son valores definitivos.

# 18. Plan de trabajo propuesto

El desarrollo debe hacerse por etapas, validando cada bloque antes de ampliar el alcance.

## Fase 0 — Documentación y decisiones
- Mantener este documento como visión maestra.
- Crear glosario y catálogo de sistemas.
- Definir el alcance del primer prototipo.
- Registrar decisiones pendientes y cambios.
- Elegir nombre, identidad y marcas ficticias.

**Criterio de salida:** visión coherente, alcance inicial y decisiones técnicas documentadas.

## Fase 1 — Prueba técnica del mundo web
- Primera escena 3D de referencia de La Habana: `prototipo-habana/`.
- Definir una plantilla visual compartida para las salas: `SALAS/PLANTILLA_VISUAL_DE_SALAS.md`.
- Probar cámara y controles de observación en escritorio y móvil.
- Añadir actividad ambiental básica (peatones, tráfico, vegetación y cielo animados).
- Siguiente: control de personaje, colisiones, optimización, pruebas de rendimiento y conexión multijugador.
- Comparar Three.js y alternativas con pruebas técnicas reales.

**Criterio de salida:** prototipo navegable y multijugador básico medido.

## Fase 2 — Backend, identidad y persistencia
- Cuentas y personajes.
- Guardado y carga.
- Autoridad del servidor.
- Economía de prueba.
- Registro de eventos y transacciones.

**Criterio de salida:** el progreso persiste y el cliente no puede alterar datos económicos por su cuenta.

## Fase 3 — Salas y primera provincia
- Una provincia inicial.
- Varias salas replicadas.
- Límite inicial configurable de jugadores.
- Cambio de sala e invitaciones.
- Estado provincial compartido.

**Criterio de salida:** jugadores en salas distintas ven los mismos resultados económicos y provinciales.

## Fase 4 — Teléfono y comunicaciones
- Interfaz del teléfono.
- Contactos, llamadas y SMS.
- Datos y paquetes.
- Aplicaciones de empleo, mercado y banco.
- Calidad de conexión simulada.

**Criterio de salida:** el teléfono funciona como centro de operaciones y refleja la conectividad del mundo.

## Fase 5 — Servicios públicos automáticos
- Electricidad, agua y telecomunicaciones.
- NPC y simulación automática.
- Incidencias y averías.
- Indicadores provinciales.
- Consecuencias sobre comercios y viviendas.

**Criterio de salida:** los servicios siguen funcionando con cero jugadores y pueden mejorar mediante trabajo.

## Fase 6 — Empresas y misiones cooperativas
- Estructura empresarial.
- Puestos y turnos.
- Formación básica.
- Misiones de reparación y mantenimiento.
- Equipos de trabajo.
- Recompensas y validación.

**Criterio de salida:** varios jugadores pueden resolver una incidencia y mejorar el estado compartido de una provincia.

## Fase 7 — Economía, mercado y abastecimiento
- Banco y transacciones.
- Mercados estatales ficticios.
- Inventarios y proveedores.
- Distribución e importación.
- Pedidos y entregas.

**Criterio de salida:** una cadena de abastecimiento funciona de principio a fin y los cambios de inventario son consistentes.

## Fase 8 — Negocios privados y protección
- Solicitudes y permisos para TCP/MIPYMES.
- Negocios digitales y físicos.
- Contratación.
- Roles y límites.
- Presupuestos, auditoría y autorizaciones.
- Automatización con NPC.

**Criterio de salida:** un propietario puede delegar operaciones sin exponer el control completo de su empresa.

## Fase 9 — Formación, ascensos y progresión
- Cursos y evaluaciones.
- Experiencia y especializaciones.
- Ascensos.
- Requisitos de negocios.
- Ritmo de progreso y balance económico.

**Criterio de salida:** la progresión inicial resulta alcanzable y el crecimiento posterior se siente satisfactorio.

## Fase 10 — Honradez y bajo mundo
- Indicadores de conducta.
- Reputación legal y criminal.
- Consecuencias.
- Sistemas policiales y judiciales ficticios.
- Reglas contra abusos y explotación.

**Criterio de salida:** las actividades tienen consecuencias coherentes y no destruyen injustamente el progreso del jugador.

## Fase 11 — Expansión y lanzamiento
- Nuevas provincias y salas.
- Optimización y pruebas de carga.
- Seguridad y protección contra trampas.
- Pruebas de economía y exploits.
- Accesibilidad y experiencia de usuario.
- Pruebas cerradas y lanzamiento progresivo.

**Criterio de salida:** estabilidad, rendimiento y economía probados con una población creciente.

# 19. Decisiones pendientes

Estas cuestiones deben resolverse antes de fijar la arquitectura o el balance definitivo:

1. Nombre final del juego y de las empresas ficticias.
2. Provincia y barrio exactos del primer prototipo.
3. Cámara definitiva: isométrica u otra variante.
4. Plataforma y dispositivos mínimos.
5. Tecnología definitiva tras pruebas comparativas.
6. Número inicial de salas y capacidad real por sala.
7. Modelo de tiempo del mundo y de los servicios.
8. Fórmulas de electricidad, agua y conectividad.
9. Fórmula de contribución de trabajadores a las misiones.
10. Costes, salarios, precios e inflación.
11. Requisitos y permisos de cada tipo de negocio.
12. Sistema detallado de policía, justicia y bajo mundo.
13. Alcance de las funciones telefónicas y sus paquetes.
14. Modelo de moderación, reclamaciones y sanciones.

# 20. Glosario inicial

- **Provincia:** región del mundo con mapa, infraestructura e indicadores propios.
- **Sala:** instancia multijugador de una provincia.
- **Estado compartido:** información económica y provincial común a todas las salas.
- **Instancia privada:** espacio personal, como una vivienda, cargado bajo demanda.
- **NPC:** personaje o trabajador controlado por el juego.
- **Incidencia:** problema de infraestructura o servicio que puede generar trabajo.
- **Misión:** conjunto de tareas para resolver una incidencia u objetivo.
- **MIPYME:** categoría de negocio privado dentro del universo ficticio.
- **TCP:** trabajador por cuenta propia o categoría equivalente del juego.
- **Honradez:** indicador de conducta del personaje.
- **Bajo mundo:** conjunto de actividades y relaciones criminales ficticias.

---

## Nota de mantenimiento

Este documento es la visión fundacional, no un contrato de implementación inmutable. Cada cambio importante debe actualizarse aquí o en documentos especializados enlazados desde el repositorio. Las decisiones nuevas deben distinguirse de las ideas iniciales, y las cifras ilustrativas deben mantenerse identificadas como ejemplos hasta que se prueben.

**Principio rector del proyecto:** el país funciona por sí solo; los jugadores pueden hacerlo funcionar mejor, construir negocios, prosperar y cambiar la vida de sus habitantes.


---

# 21. Cambio de dirección: desarrollo primero mediante interfaces

**Decisión posterior a la versión fundacional:** el desarrollo activo priorizará la simulación y las interfaces antes que la producción de arte 3D. El prototipo visual de La Habana fue retirado del árbol de trabajo para evitar que el proyecto siga invirtiendo esfuerzo en modelado antes de validar los sistemas. El historial de GitHub conserva los archivos anteriores. La plantilla visual de salas se mantiene como referencia futura, no como dependencia del prototipo de interfaces.

El teléfono del jugador será un dispositivo virtual completo, con pantalla de bloqueo, inicio, barra de estado, notificaciones, ajustes, aplicaciones y modelos de distintas gamas. Su sistema tendrá una identidad ficticia propia inspirada en patrones de uso de Android, sin copiar marcas ni interfaces propietarias exactas.

Los teléfonos tendrán fabricantes y modelos ficticios, capacidades diferentes y progresión por gama. El teléfono inicial permitirá comunicaciones y pocas gestiones; los modelos superiores habilitarán aplicaciones y herramientas adicionales. Comprar un dispositivo mejor no regalará dinero ni progreso económico.

La batería será persistente y tendrá consumo por tiempo y uso. Los apagones provinciales afectarán la posibilidad de cargar en puntos sin energía de respaldo. Batería, cobertura y estado de internet serán variables independientes. Cuando la batería se agote, las aplicaciones normales dejarán de funcionar, pero el jugador conservará movimiento y controles esenciales para evitar un bloqueo total. Se estudiarán alternativas limitadas de emergencia y puntos de carga.

La especificación completa de pantallas, modelos, aplicaciones, batería, apagones, mapa y módulos de backend se encuentra en [INTERFACES/SISTEMA_DE_TELEFONOS_Y_BACKEND.md](INTERFACES/SISTEMA_DE_TELEFONOS_Y_BACKEND.md).

**Principio añadido:** el teléfono no es un menú decorativo; es un dispositivo con capacidades, limitaciones y estado persistente. La interfaz debe mostrar fielmente lo que el backend permite hacer en cada momento.


## Identidad pública — actualización diciembre 2026
El nombre definitivo de cara al jugador es **Cuba Drak**. Las menciones históricas CUBA: SISTEMA describen el nombre anterior. El repositorio conserva su identificador actual para no romper enlaces ni automatizaciones.
