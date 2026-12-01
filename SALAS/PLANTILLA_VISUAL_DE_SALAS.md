# Plantilla visual de las salas — CUBA: SISTEMA

**Versión:** 0.1 · **Sala de referencia:** La Habana · **Estado:** primera prueba gráfica

Este documento fija reglas visuales para que cada provincia tenga personalidad propia sin que el juego parezca una colección de mapas inconexos. La primera implementación se encuentra en [prototipo-habana](../prototipo-habana/).

## 1. Dirección artística

La propuesta es un **3D estilizado con materiales creíbles y mucha vida ambiental**. No buscamos un low-poly infantil ni un fotorealismo pesado. Los edificios, vehículos y personajes deben tener siluetas claras, colores con carácter y detalles suficientes para que el jugador reconozca el lugar incluso en una cámara isométrica.

La escena debe parecer una ciudad habitada, no un decorado vacío: comercios abiertos, balcones, tendidos, plantas, ropa, señales, bancos, peatones, vehículos y pequeñas variaciones entre edificios.

## 2. Identidad de La Habana

La primera sala toma elementos del tejido urbano habanero, sin intentar reproducir un barrio real calle por calle. La ciudad debe conservar la lectura ordenada de manzanas, pero cada calle y cada fachada tiene que aportar pequeñas diferencias para que el jugador sienta que recorre un barrio concreto y no una cuadrícula clonada.

La versión ampliada contiene **siete avenidas paralelas y seis calles transversales**, separadas por 50 unidades. Forman **30 manzanas**. Cada manzana contiene dos hileras enfrentadas de cinco edificios, con **300 edificios generados** en total.

- La avenida central es más ancha y tiene doble señalización central en tono cálido.
- Las calles secundarias mantienen una calzada más estrecha, con variaciones sutiles de pavimento y marcas.
- Las aceras se dividen en tramos entre intersecciones. No deben prolongarse por encima de otra calzada ni atravesar el centro de un cruce.
- Las esquinas se resuelven con plataformas peatonales propias, unidas a los tramos de acera.
- Cada manzana combina dos filas de edificios, con distintas alturas, anchuras, colores y siluetas.
- La planta baja debe variar: comercio con escaparate, portal residencial, galería sombreada, taller o almacén y negocio familiar pequeño.
- Las entradas deben diferenciarse mediante puertas dobles, portales profundos, rejas, escalones, marquesinas, persianas y números de vivienda.
- Los pisos superiores mezclan balcones, ventanas con persianas, molduras, galerías y terrazas.
- Las azoteas pueden incluir depósitos, antenas, tendederos y pequeñas instalaciones.
- Una plazoleta vecinal con vegetación, bancos y fuente sirve como punto reconocible del barrio.
- El mobiliario, el tráfico, las palmas y las señales se distribuyen de forma irregular pero coherente, sin bloquear los recorridos peatonales.

La cuadrícula es la estructura base, no una excusa para repetir el mismo módulo. La variedad debe salir de la combinación de parcelas, arquitectura, entradas, comercios, espacios públicos y detalles de cada calle.

## 3. Paleta de color

La paleta debe ser alegre, cálida y reconocible, pero no saturada en exceso.

| Uso | Colores de referencia |
|---|---|
| Fachadas principales | Coral apagado, amarillo mango, crema, verde salvia, turquesa, azul cielo y rosa envejecido |
| Molduras y portales | Marfil, arena, piedra clara |
| Metal y rejas | Verde oscuro, carbón, hierro envejecido |
| Cristales | Azul petróleo y verde grisáceo |
| Vegetación | Varios verdes oliva, hoja tropical y verde profundo |
| Aceras | Piedra cálida, arena y gris claro |
| Calzada | Gris carbón, no negro puro |
| Acentos | Rojo teja, mostaza y turquesa |

Regla importante: no pintar todos los edificios con colores brillantes. Alternar fachadas vivas, colores neutros, zonas desgastadas y detalles renovados para que la calle tenga ritmo.

## 4. Luz y ambiente

- Luz diurna clara, sombras legibles y cielo azul suave como estado inicial.
- Modo atardecer cálido para comprobar cómo responde la misma escena a otra hora.
- No usar bloom o efectos fuertes que oculten los materiales.
- La iluminación debe ayudar a distinguir aceras, fachadas, vehículos y personas.
- Los objetos animados deben moverse con sutileza: árboles, ropa tendida, nubes, peatones, bicicletas y tráfico.

## 5. Componentes que deben reutilizarse

Las siguientes piezas formarán una biblioteca modular común:

1. Fachadas por planta y tipo arquitectónico.
2. Ventanas, persianas, rejas, balcones y molduras.
3. Portales, columnas, marquesinas y rótulos.
4. Aceras, bordillos, pasos de peatones y calzadas.
5. Farolas, bancos, papeleras, señales y paradas.
6. Árboles tropicales, palmas, jardineras y vegetación.
7. Coches, motos, bicicletas, furgones y transporte público.
8. Comercios, kioscos, talleres, almacenes y viviendas.
9. Cables, postes, antenas, depósitos y elementos de infraestructura.

Las salas deben combinar estos elementos con módulos propios de cada provincia. No basta con cambiar el color del suelo o poner otro cartel.

## 6. Personalidad de cada provincia

La plantilla común define cámara, legibilidad, escala, calidad de materiales, interfaz, densidad y comportamiento ambiental. La identidad provincial define arquitectura, vegetación, distribución, paleta dominante, mobiliario, paisaje, clima, transporte y sonidos.

Ejemplos de dirección futura, todavía no cerrados:

- **La Habana:** tejido urbano denso, portales, balcones, mezcla arquitectónica, tráfico y vida de calle.
- **Matanzas:** relación más visible entre ciudad, bahía, puentes y desniveles.
- **Villa Clara:** combinación de centro urbano, plazas, calles arboladas y zonas industriales.
- **Santiago de Cuba:** relieve más marcado, calles en pendiente, vegetación y arquitectura adaptada a la topografía.

Estos ejemplos son orientaciones visuales, no diseños de mapa aprobados.

## 7. Cámara y lectura

La escena de referencia incorpora dos modos de cámara: vista aérea ortográfica para leer la distribución de varias manzanas y recorrido en primera persona para caminar a nivel de calle. En la vista aérea, el encuadre inicial debe mostrar varias avenidas y calles transversales. En el recorrido, la cámara debe moverse a altura humana, con controles de teclado y ratón en PC y controles táctiles en móvil. Ambos modos deben permitir:

- Entender la distribución del barrio sin perder la sensación de volumen.
- Girar y acercar la vista aérea para observar edificios, personajes y comercios.
- Recorrer las calles a pie sin atravesar edificios.
- Mantener una lectura y controles cómodos en pantallas pequeñas.
- Evitar que los edificios o los elementos de interfaz tapen lo importante.

El control de cámara no sustituye al sistema definitivo de personaje: falta añadir avatar visible, animaciones, colisiones completas con mobiliario y límites de circulación, y probar rendimiento en dispositivos reales.

## 8. Rendimiento y producción

El prototipo utiliza geometría procedural y limita la resolución de renderizado a 1,5 veces el píxel del dispositivo. También limita la resolución del mapa de sombras.

Antes de convertirlo en una sala de producción habrá que:

- Agrupar geometrías repetidas e instanciar vegetación y mobiliario.
- Crear niveles de detalle (LOD) para edificios y objetos lejanos.
- Usar atlas de texturas y materiales compartidos.
- Separar interiores y cargar bajo demanda casas, tiendas y edificios visitables.
- Aplicar culling por cámara y distancia.
- Medir FPS, memoria y tiempo de carga en móviles modestos.
- Sustituir los personajes geométricos por modelos y animaciones optimizados.
- Mantener el número de NPC y vehículos dinámicos dentro de límites configurables.

Los valores de capacidad y rendimiento no se considerarán aprobados hasta medirlos en dispositivos reales.

## 9. Qué debe conservar cada sala

- La misma calidad de iluminación y materiales.
- La misma escala de personajes, puertas, vehículos y mobiliario.
- La misma legibilidad de señalización e interfaz.
- La misma densidad de pequeños detalles, sin saturar.
- La sensación de actividad, aunque el número de jugadores conectados sea bajo.
- La identidad propia de la provincia y del barrio.

## 10. Criterio de aceptación de la plantilla

La plantilla visual estará lista para replicarse cuando una sala:

1. Se reconozca como el lugar que representa.
2. Tenga una cuadrícula urbana amplia, con continuidad de calles por delante, detrás y entre bloques.
3. Las manzanas estén distribuidas de forma coherente, sin que todas las calles, fachadas ni entradas parezcan copias.
4. Las aceras no invadan las calzadas ni crucen el centro de las intersecciones.
5. Los peatones sigan rutas válidas por las aceras y no caminen en el sitio ni atraviesen edificios.
6. Tenga una paleta equilibrada y una composición coherente.
7. Se sienta habitada mediante actividad ambiental y objetos cotidianos.
8. Permita leer calles, edificios, comercios y zonas de trabajo.
9. Mantenga controles cómodos en ordenador y móvil.
10. Funcione con rendimiento aceptable en equipos modestos.
11. Pueda ampliarse con nuevos módulos sin rehacer toda la escena.

## 11. Referencias de investigación

La dirección arquitectónica se basa en rasgos documentados de La Habana, no en copiar una fotografía o un edificio concreto:

- Society of Architectural Historians, [Scaffolding and a City in Section: An Introduction to La Habana](https://sah.org/2016/12/05/scaffolding-and-a-city-in-section-an-introduction-to-la-habana/): diversidad de estilos, soportales, balcones, rejas, persianas, galerías y elementos de sombra.
- INTBAU, [2019 Havana International Study Tour](https://www.intbau.org/2019-havana-international-study-tour/): calzadas, portales comerciales, quintas, trazado de El Vedado y relación de la ciudad con el Malecón.
- Referencias fotográficas de calles y fachadas habaneras: [galería de La Habana Vieja](https://www.hola.com/viajes/galeria/20200403164883/cuba-la-habana-vieja-maravillas-desde-mi-pantalla/4/).

Las fotografías sirven como orientación de arquitectura, color y ambiente. No se incorporan como texturas ni como activos del juego.
