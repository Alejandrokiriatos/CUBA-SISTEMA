# Sistema de interfaces y teléfonos — CUBA: SISTEMA

**Versión:** 0.1 · **Estado:** nueva dirección de desarrollo · **Prioridad:** backend y experiencia móvil  
**Decisión:** el prototipo de ciudad 3D deja de ser la prioridad activa. La carpeta `prototipo-habana/` y su publicación fueron retiradas del árbol de trabajo; Git conserva el historial. La documentación `SALAS/PLANTILLA_VISUAL_DE_SALAS.md` se conserva únicamente como referencia artística futura, no como requisito para avanzar.

## 1. Principio de diseño

CUBA: SISTEMA pasa a desarrollarse primero como una simulación social, laboral y económica dirigida por interfaces. El jugador no necesita recorrer un edificio 3D para usar un banco, administrar una empresa, solicitar empleo, comprar, estudiar o viajar. Las acciones que tengan sentido físico —reparar una antena, transportar mercancía, atender una instalación— se representan como actividades, misiones o escenas ligeras cuando aporten valor.

La interfaz no será una colección de pantallas falsas: cada botón ejecutará una operación contra sistemas persistentes del juego. El servidor valida dinero, inventarios, permisos, batería, llamadas, pedidos, empleos y cambios de estado provincial.

## 2. Estructura de navegación

### Interfaz principal
- Barra superior: avatar, nombre, nivel, saldo resumido, hora del juego, ubicación y estado de conexión.
- Panel central configurable: actividad/misión actual, avisos importantes, accesos contextuales y resumen provincial.
- Navegación inferior: Inicio, Teléfono, Chat, Mapa, Inventario y Perfil.
- Los accesos a Negocios, Empleo, Banco y Servicios pueden estar en Inicio y dentro de las aplicaciones del teléfono; no se implementan dos sistemas de datos distintos.

### Teléfono como dispositivo real
Al abrir Teléfono no se muestra simplemente un menú de juego: aparece un dispositivo completo, con marco, pantalla, barra de estado, hora, señal, porcentaje de batería, pantalla de bloqueo, inicio, iconos, panel rápido, notificaciones, ajustes y aplicaciones. El diseño tendrá lenguaje visual de sistema operativo móvil moderno inspirado en patrones de Android, pero con identidad ficticia propia, sin copiar logotipos, nombres comerciales ni pantallas propietarias exactas.

Se admitirán varios fabricantes ficticios y familias de dispositivos. Cada modelo tendrá tamaño/resolución lógica, diseño exterior, versión del sistema, capacidad de batería, consumo, memoria/capacidad de aplicaciones y catálogo de funciones.

## 3. Marcas, modelos y progresión

Las marcas serán ficticias para que el universo tenga identidad propia. Ejemplos provisionales: **Nébula**, **Orbe**, **Taino Mobile** y **Vector**. Los nombres no están aprobados.

### Gama inicial
- Teléfono básico económico.
- Llamadas entrantes y salientes.
- Contactos limitados y SMS básicos.
- Reloj, pantalla de bloqueo y estado de batería.
- Sin banco completo, mercado avanzado ni administración empresarial.

### Gama media
- Más autonomía, almacenamiento y aplicaciones.
- Banco, mercado, mapas, empleo, formación y pedidos.
- Mensajería y herramientas de organización.
- Mejor conectividad y capacidad para ejecutar varias aplicaciones.

### Gama alta
- Mayor autonomía y rendimiento.
- Gestión empresarial avanzada, informes, automatizaciones y herramientas profesionales.
- Aplicaciones simultáneas, mapas detallados y funciones de productividad.
- No concede dinero ni ventajas económicas gratuitas: habilita herramientas y comodidad.

La progresión debe ser funcional y legible: el jugador ve qué aplicación requiere qué nivel de sistema o hardware, por qué está bloqueada y qué teléfono puede desbloquearla. Las aplicaciones críticas de seguridad y las comunicaciones de emergencia no deben quedar bloqueadas detrás de un teléfono caro.

## 4. Batería y apagones

La batería es un recurso persistente del dispositivo, no una barra decorativa.

Cada modelo define:
- Capacidad máxima en mAh/unidades internas.
- Consumo en reposo y por aplicación.
- Consumo de pantalla, llamadas, navegación, datos y tareas intensivas.
- Salud/desgaste de batería a largo plazo, si se incorpora al balance.
- Tiempo de carga según cargador, fuente y disponibilidad eléctrica.

La batería baja con el paso del tiempo del juego y con el uso. Los apagones de la provincia afectan la disponibilidad de carga en viviendas, comercios y puntos públicos, salvo que tengan generador, batería de respaldo o suministro alternativo. La energía y el estado de red son sistemas separados: puede haber batería sin cobertura, o cobertura con el teléfono casi descargado.

### Cuando se agota
- El teléfono entra en estado apagado y no permite usar aplicaciones normales ni iniciar llamadas.
- Se conserva una reserva de emergencia configurable para evitar que la mecánica bloquee injustamente al jugador; por ejemplo, un aviso o una llamada de emergencia muy limitada, si el balance lo permite.
- El jugador conserva los controles básicos del juego, su desplazamiento y el acceso a información mínima que no dependa del teléfono.
- El mapa de orientación básico puede estar disponible como conocimiento local simplificado o mapa físico, pero no debe fingir que el teléfono apagado sigue ofreciendo GPS, chat o datos en vivo.
- El jugador puede buscar un punto con electricidad, pedir ayuda presencial, usar un cargador portátil o acudir a una instalación pública habilitada.

La batería no debe convertir un apagón en una trampa. Debe crear decisiones: cargar antes, comprar una batería externa, conseguir un teléfono más eficiente, usar menos aplicaciones o buscar un lugar con energía.

## 4.1 Clima, red eléctrica e internet como sistemas conectados

El entorno de cada localidad afecta a la infraestructura, no solo al aspecto visual. La meteorología de juego se calcula de forma determinista por localidad y periodo: despejado, nublado, lluvia, tormenta eléctrica o calor intenso. Un ciclo meteorológico dura cuatro horas simuladas.

- El calor eleva la demanda eléctrica. Cuando la estabilidad baja sin llegar al apagón, también se reduce la velocidad de carga del teléfono.
- La lluvia, el viento y las tormentas deterioran los tendidos, las antenas y los enlaces de retorno.
- La electricidad tiene un indicador de salud y estabilidad por localidad.
- La señal de radio, la disponibilidad de internet y la batería del teléfono son estados diferentes. La antena puede conservar señal aunque el enlace de fibra o retorno de datos esté caído.
- Las antenas tienen respaldo propio: durante un apagón pueden seguir transportando datos por un tiempo, pero la batería se agota si no vuelve el suministro.
- Aunque la antena continúe encendida, la tormenta o un enlace degradado pueden bajar la calidad, la velocidad y la latencia.
- Cuando no existe una ruta de datos funcional, el servidor rechaza operaciones que requieren conexión. Los datos locales en caché deben mostrar su hora y no fingir que están actualizados.

La interfaz muestra condición ambiental, temperatura, viento, lluvia, demanda eléctrica, estabilidad de la red, respaldo de antena, modo de conexión, calidad, velocidad estimada y latencia. Una conexión débil también añade espera a las solicitudes del juego.

**Escala de tiempo del prototipo:** un minuto real representa una hora simulada. Las reglas son parámetros iniciales de jugabilidad, no una predicción meteorológica ni una simulación física de ingeniería.

## 5. Aplicaciones del teléfono

Las aplicaciones se desbloquean por modelo/versión y por progreso del jugador, no por capricho de la interfaz.

- Teléfono: llamadas, registro, contactos y favoritos.
- Mensajes: SMS y conversaciones.
- Chat: comunicación del juego, con límites de conectividad.
- Banco: saldo, transferencias, pagos e historial.
- Empleo: ofertas, solicitudes, turnos y nóminas.
- Empresas: panel del propietario, empleados, permisos, presupuestos e informes.
- Mercado: productos, vendedores, precios, pedidos y entregas.
- Estudios: cursos, evaluaciones y certificados.
- Mapa: ubicación, destinos, puntos de interés y estado de rutas.
- Viajes: transporte interprovincial, terminales y aeropuertos.
- Servicios: electricidad, agua, telecomunicaciones e incidencias.
- Noticias: avisos nacionales y provinciales.
- Ajustes: batería, sonido, privacidad, accesibilidad y personalización.

La conectividad provincial afecta a las aplicaciones que dependen de red. Se pueden conservar datos locales en caché, pero deben marcarse con hora de actualización y no presentarse como información actual cuando estén desfasados.

## 6. Provincias, localidades y aeropuertos

El mapa será una interfaz de navegación por niveles: país → provincia → localidad/zona → punto de interés. El catálogo de provincias y destinos se guardará como datos, no como botones codificados manualmente. Se contemplan las 15 provincias cubanas y el municipio especial Isla de la Juventud. Cada provincia tendrá hasta cinco destinos principales iniciales, ampliables sin cambiar la interfaz.

Los aeropuertos se registran como puntos de interés con identificador, localidad, estado, rutas y requisitos. Se preparará el modelo de datos para destinos internacionales futuros, pero no se mostrarán rutas internacionales jugables hasta que esos países existan en el contenido. Los viajes nacionales mantienen el objetivo de transición breve ya documentado (aproximadamente hasta 60 segundos, sujeto a balance).

## 7. Backend: sistemas que hacen que el juego funcione

El backend es la parte central y no debe tratarse como trivial. Se construirá por módulos, con una única fuente de verdad:
1. Identidad, personajes y persistencia.
2. Tiempo del juego y eventos programados.
3. Provincias, localidades, salas y estado compartido.
4. Inventario, dinero, banco y libro de transacciones.
5. Teléfonos, modelos, batería, carga y aplicaciones instaladas.
6. Red móvil, cobertura, apagones y conectividad.
7. Contactos, llamadas, SMS y chat.
8. Empleos, empresas, permisos, turnos y nóminas.
9. Servicios públicos, incidencias, NPC y misiones.
10. Mercado, proveedores, pedidos y transporte.
11. Viajes, rutas y aeropuertos.
12. Auditoría, moderación y protección contra duplicación/abusos.

El cliente nunca decide por sí solo el saldo, la duración real de la batería, el inventario, los permisos o el resultado de una misión. Toda operación sensible se valida en servidor y se registra de forma auditable.

## 8. Reglas de experiencia y equilibrio

- El teléfono inicial permite participar, no administrar toda la economía.
- Un teléfono caro mejora herramientas y comodidad, no compra progreso.
- La falta de electricidad afecta la carga, no borra el progreso ni detiene el país.
- La red móvil y la batería son variables distintas.
- Las comunicaciones esenciales deben tener alternativas para no dejar al jugador aislado de forma permanente.
- Las aplicaciones muestran errores útiles: sin batería, sin cobertura, servidor temporalmente inaccesible o permiso insuficiente.
- El sistema debe ser usable desde móvil y escritorio, con interfaz adaptable.
- El backend se prueba con datos simulados antes de conectar un mundo 3D.

## 9. Orden de implementación

1. Sistema visual de dispositivo y navegación entre pantallas.
2. Catálogo de marcas/modelos y especificaciones de hardware.
3. Batería, consumo, carga y apagones.
4. Instalación/desbloqueo de aplicaciones según modelo.
5. Identidad, guardado y API autoritativa.
6. Contactos, llamadas, SMS y chat.
7. Banco, empleo, empresas y mercado.
8. Mapa nacional, provincias, localidades y aeropuertos.
9. Servicios públicos, incidencias y misiones.
10. Integración con salas y mundo espacial ligero cuando sea necesario.

## 10. Criterios de aceptación del primer prototipo

- El jugador puede abrir y cerrar un teléfono visualmente reconocible como dispositivo.
- La pantalla de bloqueo muestra hora, señal y batería.
- El modelo básico solo ofrece las funciones iniciales definidas.
- Una llamada consume batería y minutos según las reglas.
- El tiempo del juego reduce la carga incluso sin abrir aplicaciones.
- Un apagón impide cargar en puntos sin respaldo eléctrico.
- Al agotarse la batería, las aplicaciones normales dejan de funcionar.
- El jugador sigue pudiendo desplazarse y usar los controles esenciales.
- Cambiar de teléfono cambia las capacidades sin perder contactos, saldo ni datos de cuenta.
- El estado se guarda y valida en backend; recargar la página no restaura batería ni duplica dinero.

## 11. Decisiones pendientes

- Nombres y aspecto final de las marcas ficticias.
- Capacidad y autonomía de cada modelo.
- Velocidad del tiempo del juego y equivalencia con tiempo real.
- Consumo numérico de llamadas, pantalla, datos y aplicaciones.
- Si el teléfono básico permite SMS además de llamadas.
- Qué comunicaciones de emergencia sobreviven con batería crítica.
- Cuáles aplicaciones funcionan offline y durante cuánto tiempo.
- Costes, disponibilidad y ubicación de cargadores, baterías externas y puntos de carga.
- Tecnología de backend y despliegue tras una prueba técnica.
