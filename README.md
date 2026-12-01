# CUBA: SISTEMA — prototipo inicial

Primera versión ejecutable de la **Etapa 1**: interfaz web, API de servidor, registro, inicio/cierre de sesión y personaje persistente.

## Requisitos
- Node.js 22 o superior
- npm

## Ejecutar
```bash
npm install
npm run dev
``
Abrir `http://localhost:3000`.

## Compilar y ejecutar
```bash
npm run typecheck
npm run build
npm start
``

## API inicial
- `GET /api/health` — estado del servidor.
- `POST /api/auth/register` — { "email": "...", "password": "..." }.
- `POST /api/auth/login` — inicio de sesión.
- `GET /api/auth/me` — cuenta y personaje de la sesión.
- `POST /api/auth/logout` — cierre de sesión.
- `PATCH /api/character` — { "displayName": "..." }.
- `GET /api/world/summary` — resumen inicial del mundo (requiere sesión).

## Decisiones técnicas
- TypeScript + Fastify.
- SQLite con WAL y claves foráneas para el prototipo local.
- Argon2id para contraseñas.
- Tokens aleatorios de sesión; la base de datos almacena su hash, no el token.
- Cookie HttpOnly, SameSite=Lax y Secure en producción.
- La identidad y el personaje se validan y guardan en servidor.

## Estado real
- [x] Estructura inicial del servidor.
- [x] Registro y autenticación.
- [x] Sesiones persistentes con expiración.
- [x] Creación automática del personaje inicial.
- [x] Cambio de nombre del personaje.
- [x] Interfaz web adaptable de acceso y perfil.
- [x] Registro de auditoría básico.
- [ ] Pruebas automatizadas de API y concurrencia.
- [ ] Recuperación/verificación de correo y límites antiabuso.
- [ ] PostgreSQL para despliegue multiinstancia.
- [ ] Primera presencia multijugador en tiempo real.

**Importante:** esto es un prototipo de desarrollo, no un servidor público preparado para miles de jugadores. SQLite es únicamente la base local inicial; antes de ejecutar varias instancias se migrará a PostgreSQL y se añadirán controles de producción.
