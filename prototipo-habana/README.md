# Prototipo visual — La Habana

Este directorio contiene la primera escena 3D navegable de **CUBA: SISTEMA**. La intención es fijar una dirección visual reutilizable para las salas de las demás provincias.

## Abrir la escena

### Abrir la escena ahora
Vista interactiva de desarrollo:

https://raw.githack.com/Alejandrokiriatos/CUBA-SISTEMA/main/prototipo-habana/index.html

Este visor externo puede mostrar una confirmación antes de ejecutar el HTML. Es un servicio gratuito ajeno a GitHub y no ofrece garantía formal de disponibilidad; está pensado para revisar la escena mientras se desarrolla. Para evitar ver una versión guardada en caché, se puede añadir un parámetro de versión al enlace.

### Publicación propia en GitHub Pages (opcional)
La dirección prevista sería:

https://alejandrokiriatos.github.io/CUBA-SISTEMA/

Para activarla una sola vez, entra en **Settings → Pages → Build and deployment**, selecciona **GitHub Actions** como origen y guarda. Después abre **Actions** y ejecuta manualmente «Publicar prototipo visual de La Habana». El flujo está preparado, pero el token conectado no tiene permiso para crear el sitio Pages por primera vez.

El estado de publicación se puede comprobar en la pestaña **Actions** del repositorio.

### Ejecutarla en local
No abras el HTML directamente con `file://`, porque utiliza módulos JavaScript. Desde la raíz del repositorio ejecuta:

```bash
python -m http.server 8000
```

Después abre:

```
http://localhost:8000/prototipo-habana/
```

También se puede servir con cualquier servidor estático.

## Controles

- Vista aérea: arrastrar para girar, rueda o pellizco para acercar, y botón secundario para desplazar.
- **Vista inicial**: volver a la cámara aérea amplia.
- **Recorrer**: entrar en primera persona a nivel de calle.
- En PC, **WASD** mueve, **Mayús** corre y el ratón mira (haz clic en la escena para capturar el ratón; **Esc** lo libera).
- En móvil, el joystick izquierdo mueve y arrastrar sobre la escena cambia la dirección de la mirada.
- **Atardecer**: cambiar gradualmente la iluminación y el cielo.

## Qué representa

La escena muestra una cuadrícula urbana ficticia inspirada principalmente en Centro Habana. La ampliación conserva el planteamiento de la primera versión: avenidas paralelas con edificios a ambos lados y calles transversales que conectan el barrio y continúan por detrás de las hileras. El trazado actual contiene cinco avenidas longitudinales y cuatro calles transversales, que organizan 12 manzanas rectangulares. En cada manzana se generan dos filas enfrentadas de cuatro edificios (96 edificios en total). Las fachadas varían en altura, anchura, color y estilo: clásico, Art Déco, moderno y casas de barrio. La distribución es regular y no gira edificios al azar.

Incluye portales, balcones, rejas, persianas, azoteas, depósitos de agua, tendidos eléctricos, aceras, palmas, comercios y coches clásicos. Se ha añadido actividad ambiental con tráfico en varias calles, peatones, bicicleta, nubes y vegetación animada.

Los nombres de comercios y los indicadores de sala son de demostración. No representan empresas reales, jugadores conectados ni datos reales del servidor.

## Estado y límites

Es una **prueba de dirección artística y navegación**, no una sala multijugador terminada. Incluye una cámara aérea y un modo de recorrido en primera persona, con desplazamiento básico y bloqueo sencillo frente a edificios. Todavía no incluye un avatar visible, animaciones de personaje, sincronización multijugador, NPC con IA, interiores interactivos, economía ni física de vehículos. La ciudad está construida con geometría procedural y materiales generados en el navegador; todavía no utiliza modelos 3D de producción.

La escena carga Three.js desde CDN y fija la versión `0.187.0` para que el resultado no cambie silenciosamente entre visitas. Para distribuir una versión de producción habrá que decidir si se empaqueta la librería y se optimiza la geometría.

## Dirección visual

La referencia de arquitectura se documenta en [../SALAS/PLANTILLA_VISUAL_DE_SALAS.md](../SALAS/PLANTILLA_VISUAL_DE_SALAS.md).
