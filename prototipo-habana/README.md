# Prototipo visual — La Habana

Este directorio contiene la primera escena 3D navegable de **CUBA: SISTEMA**. La intención es fijar una dirección visual reutilizable para las salas de las demás provincias.

## Abrir la escena

### Vista publicada
La dirección prevista es:

https://alejandrokiriatos.github.io/CUBA-SISTEMA/

**Configuración inicial pendiente:** GitHub no permitió que el token del flujo crease por sí solo el sitio Pages. Para activar la publicación una sola vez, entra en **Settings → Pages → Build and deployment**, selecciona **GitHub Actions** como origen y guarda. Después abre **Actions** y vuelve a ejecutar el flujo fallido. Los siguientes cambios en `prototipo-habana/` se publicarán automáticamente.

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

- Arrastrar con el ratón o el dedo: girar la cámara.
- Rueda o gesto de pellizco: acercar y alejar.
- Arrastrar con botón secundario: desplazar la vista.
- **Vista inicial**: restablecer la cámara.
- **Atardecer**: cambiar gradualmente la iluminación y el cielo.
- Doble clic: restablecer la vista.

## Qué representa

La escena muestra una manzana urbana ficticia inspirada principalmente en Centro Habana y en elementos de la arquitectura habanera: fachadas de colores, portales, balcones, rejas, persianas, azoteas, depósitos de agua, tendidos eléctricos, aceras, palmas, comercios y coches clásicos. Se ha añadido actividad ambiental con tráfico, peatones, bicicleta, nubes y vegetación animada.

Los nombres de comercios y los indicadores de sala son de demostración. No representan empresas reales, jugadores conectados ni datos reales del servidor.

## Estado y límites

Es una **prueba de dirección artística y renderizado**, no una sala multijugador terminada. Todavía no incluye movimiento controlado de un jugador, sincronización, NPC con IA, colisiones, economía, física de vehículos ni sistemas de provincia. La ciudad está construida con geometría procedural y materiales generados en el navegador; todavía no utiliza modelos 3D de producción.

La escena carga Three.js desde CDN y fija la versión `0.187.0` para que el resultado no cambie silenciosamente entre visitas. Para distribuir una versión de producción habrá que decidir si se empaqueta la librería y se optimiza la geometría.

## Dirección visual

La referencia de arquitectura se documenta en [../SALAS/PLANTILLA_VISUAL_DE_SALAS.md](../SALAS/PLANTILLA_VISUAL_DE_SALAS.md).
