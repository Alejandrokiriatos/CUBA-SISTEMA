# Prototipo visual — La Habana

Este directorio contiene la primera escena 3D navegable de **CUBA: SISTEMA**. La intención es fijar una dirección visual reutilizable para las salas de las demás provincias.

## Abrir la escena

### Abrir la escena ahora
Vista interactiva de desarrollo:

https://rawcdn.githack.com/Alejandrokiriatos/CUBA-SISTEMA/b57bf99a1ee8a8f4fe3485dcafdf59024f4906b0/prototipo-habana/index.html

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

La escena muestra un barrio ficticio inspirado en Centro Habana, ampliado a **30 manzanas**: siete avenidas paralelas y seis calles transversales, con separaciones regulares de 50 unidades. Cada manzana contiene dos hileras de cinco inmuebles, para un total de **300 edificios**. La avenida central es más ancha y tiene una señalización propia; las demás calles alternan ligeras diferencias de pavimento y aceras.

Las fachadas conservan el estilo 3D de la versión anterior, pero la planta baja ya no repite una misma entrada: hay cinco familias de acceso, entre ellas comercios, portales residenciales, galerías, talleres/almacenes y pequeños negocios familiares. También se añadió una plazoleta vecinal como punto reconocible del barrio.

Las aceras y los bordillos se construyen por tramos, se interrumpen antes de las calzadas transversales y se conectan mediante superficies de esquina. La intención es que no aparezcan franjas de acera cruzando el centro de las calles.

La escena incluye balcones, rejas, persianas, azoteas, depósitos de agua, tendidos eléctricos, palmas, jardineras, farolas, comercios ficticios, vehículos y peatones. Hay 60 peatones ambientales distribuidos por las manzanas; cada uno sigue una ruta cerrada por las aceras y gira al llegar a las esquinas, en vez de avanzar indefinidamente por una línea recta.

Los nombres de comercios y los indicadores de sala son de demostración. No representan empresas reales, jugadores conectados ni datos reales del servidor.

## Estado y límites

Es una **prueba de dirección artística y navegación**, no una sala multijugador terminada. Incluye una cámara aérea y un modo de recorrido en primera persona, con desplazamiento básico y bloqueo sencillo frente a edificios. Los peatones son animaciones ambientales con recorridos predefinidos, no NPC con IA ni personajes interactivos. Todavía no incluye un avatar visible para el jugador, sincronización multijugador, interiores interactivos, economía ni física de vehículos. La ciudad está construida con geometría procedural y materiales generados en el navegador; todavía no utiliza modelos 3D de producción.

La escena carga Three.js desde CDN y fija la versión `0.187.0` para que el resultado no cambie silenciosamente entre visitas. Para distribuir una versión de producción habrá que decidir si se empaqueta la librería y se optimiza la geometría.

## Dirección visual

La referencia de arquitectura se documenta en [../SALAS/PLANTILLA_VISUAL_DE_SALAS.md](../SALAS/PLANTILLA_VISUAL_DE_SALAS.md).
