# Despliegue de Cuba Drak e InfinityFree

## Decisión técnica (5 de diciembre de 2026)

InfinityFree Free Hosting no puede ejecutar el servidor actual de Cuba Drak. El proyecto no es una web estática: el backend está implementado en Node.js con Fastify, SQLite mediante `better-sqlite3`, Argon2, sesiones y procesos periódicos de simulación.

La documentación pública de InfinityFree indica que el hosting gratuito admite PHP y MySQL, pero no Node.js, procesos persistentes, WebSockets, cron ni acceso remoto a MySQL. También indica que el servicio está destinado a alojar páginas web, no APIs ni bases de datos para aplicaciones externas.

Por tanto, NO se debe subir `src/server.ts`, `dist/server.js`, `data/cuba-sistema.sqlite` ni intentar iniciar `npm start` dentro de InfinityFree.

## Opción recomendada para probar gratis y sin tarjeta: Cloudflare Quick Tunnel

Para una prueba cerrada ahora mismo, la opción más simple es mantener el servidor Node.js y SQLite en el PC donde ya funciona y publicarlo temporalmente con Cloudflare Quick Tunnel.

- No requiere crear cuenta de Cloudflare, comprar dominio ni introducir tarjeta.
- Entrega una URL HTTPS temporal `*.trycloudflare.com`.
- No cambia el backend, la SQLite ni la arquitectura del proyecto.
- El PC debe permanecer encendido, con `npm start` y `cloudflared` abiertos.
- La URL deja de funcionar al cerrar el túnel y cambia al crear uno nuevo.
- Es para desarrollo y pruebas, no para alojar una beta pública permanente. Tiene límite de 200 solicitudes simultáneas en curso y no admite Server-Sent Events.

### Pasos en Windows

Terminal 1 — iniciar el servidor desde la carpeta del proyecto:

```powershell
npm start
```

Terminal 2 — instalar Cloudflare Tunnel una sola vez (Windows 10/11 con WinGet):

```powershell
winget install --id Cloudflare.cloudflared
```

Después de instalarlo, abre una nueva PowerShell y ejecuta:

```powershell
cloudflared tunnel --url http://localhost:3000
```

Copia la dirección HTTPS `https://....trycloudflare.com` que imprime la terminal y compártela solo con los testers autorizados. Cualquier persona que conozca la URL puede entrar, crear cuentas y probar el juego. Para detener el acceso, cierra la terminal del túnel.

No cierres la terminal de `npm start`. Tampoco apagues el PC mientras los testers estén jugando. La base `data/cuba-sistema.sqlite` permanece en tu disco local; aun así, realiza una copia de seguridad antes de una sesión de pruebas.

## Otras plataformas gratuitas evaluadas

- **Render:** permite crear servicios gratuitos sin pagar en el alta, pero los servicios gratuitos se duermen tras 15 minutos sin tráfico y tardan cerca de un minuto en volver. Su sistema de archivos es efímero y pierde SQLite al reiniciar, dormir o desplegar. Su PostgreSQL gratuito vence a los 30 días. No recomiendo subir la base actual allí sin una migración de persistencia.
- **Koyeb:** ofrece una instancia gratuita limitada, pero su documentación de precios explica que solicita tarjeta para verificar la cuenta. No cumple el requisito de no introducir tarjeta.
- **InfinityFree:** sí puede servir para el frontend estático, pero no puede ejecutar el backend Node.js de Cuba Drak.
- **GitHub Pages:** sirve para un prototipo estático, pero no ejecuta Fastify ni conserva la base del juego.

## Arquitectura viable si se conserva InfinityFree

1. **InfinityFree:** alojar únicamente el frontend estático de `public/` (HTML, CSS, JavaScript, iconos, imágenes, manifest y service worker).
2. **Servidor independiente compatible con Node.js:** ejecutar Fastify y todos los módulos de simulación.
3. **Persistencia independiente:** alojar la base de datos en un volumen persistente compatible con SQLite o migrar de forma planificada a una base de datos gestionada compatible con el backend.
4. **Conexión web:** configurar una URL HTTPS pública para la API, CORS con una lista explícita de dominios y cookies de sesión seguras para peticiones cross-origin (`SameSite=None; Secure` cuando corresponda).
5. **Cliente:** sustituir las rutas relativas `/api/...` por una URL de API configurable sin incrustar secretos en el frontend.

Esta arquitectura requiere un host externo para el backend. El navegador puede descargar la interfaz desde InfinityFree y comunicarse con el backend externo, siempre que este permita el origen web mediante CORS y gestione correctamente las cookies.

## Riesgos que deben resolverse antes de publicar

- El cliente actual usa rutas relativas y `credentials: "same-origin"`; no funcionará con una API en otro dominio sin adaptación.
- La sesión actual depende de cookies; no se deben guardar contraseñas, tokens administrativos ni secretos en JavaScript.
- La simulación necesita persistencia real. No usar un sistema de archivos efímero para la base SQLite.
- Los ciclos de mantenimiento, viajes, electricidad, agua y abastecimiento no pueden depender de cron de InfinityFree.
- InfinityFree aplica una protección de navegador que puede bloquear llamadas automatizadas/API dirigidas a sus propios endpoints. No se debe alojar allí el backend API.
- El frontend debe usar HTTPS para que las cookies cross-origin seguras y la PWA funcionen correctamente.
- No publicar hasta probar registro, login, sesión, logout, mensajería, economía, inventario y persistencia tras reinicio en el host definitivo.

## Publicación del frontend estático

Cuando la API externa esté elegida y configurada:

1. Compilar/verificar el proyecto en un entorno Node compatible.
2. Copiar el contenido de `public/` directamente a `htdocs/` mediante FTP o el administrador de archivos.
3. No subir `node_modules`, SQLite, claves, archivos `.env` ni el servidor Node.
4. Configurar la URL pública de la API en el cliente.
5. Probar el flujo completo desde el dominio HTTPS de InfinityFree.

La documentación de InfinityFree indica que los archivos del sitio deben quedar directamente dentro de `htdocs`, no en una carpeta anidada.

## Fuentes consultadas

- Cloudflare Quick Tunnels: https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/
- Cloudflare Tunnel Windows / WinGet: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/
- Render free services and database limits: https://render.com/docs/free
- Render first deployment / no payment required: https://render.com/docs/your-first-deploy
- Koyeb payment-method requirement: https://www.koyeb.com/docs/faqs/pricing
- InfinityFree: capacidades y límites del hosting gratuito: https://forum.infinityfree.com/t/what-can-i-do-with-my-hosting-account/49316
- InfinityFree: soporte de Node.js: https://forum.infinityfree.com/t/nodejs-and-subdomains/90423/10
- InfinityFree: límites de API y acceso automatizado: https://forum.infinityfree.com/t/why-isnt-api-access-working-on-my-website/115198
- InfinityFree: ubicación de archivos del sitio en `htdocs`: https://forum.infinityfree.com/t/why-do-i-see-the-default-welcome-page/49317

## Estado

Investigación completada. No se ha publicado el juego ni se ha cambiado la base de datos. Recomendación inmediata para pruebas: Cloudflare Quick Tunnel hacia el servidor local. Para una beta pública permanente, primero habrá que elegir un host Node.js con persistencia adecuada y resolver el almacenamiento; InfinityFree por sí solo no sirve para el backend actual.
