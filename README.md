# CUBA: SISTEMA — prototipo inicial

Primera base ejecutable del juego: aplicación web con API de servidor, registro, inicio de sesión, personaje persistente y sesiones almacenadas en SQLite.

## Requisitos
- Node.js 22 o superior
- npm

## Ejecutar en desarrollo
```bash
npm install
npm run dev
``
Abrir `http://localhost:3000` (la interfaz web se incorporará en el siguiente bloque). La API queda disponible en `/api`.

## Comprobación
```bash
curl http://localhost:3000/api/health
``

## Endpoints iniciales
- `POST /api/auth/register` — { "email": "...", "password": "..." }
- `POST /api/auth/login` — inicia sesión.
- `GET /api/auth/me` — cuenta y personaje autenticados.
- `POST /api/auth/logout` — cierra la sesión actual.
- `PATCH /api/character` — { "displayName": "..." }
- `GET /api/world/summary` — resumen inicial del mundo.

## Decisiones técnicas
- TypeScript + Fastify para el servidor.
- SQLite en desarrollo, con WAL y claves foráneas; el diseño de repositorios permitirá migrar a PostgreSQL cuando se prepare un entorno multiinstancia.
- Contraseñas con Argon2id.
- Tokens de sesión aleatorios, guardados como hash y con expiración.
- La identidad y el personaje se guardan en servidor. El navegador no puede asignar IDs ni modificar el estado directamente.

## Estado
Etapa 1 en construcción. Esto es una base de backend, no una versión pública ni un servidor preparado todavía para miles de jugadores. Antes de desplegar en producción se añadirán límites de peticiones, verificación de correo, recuperación segura, protección CSRF/origen, migraciones versionadas, pruebas automatizadas y PostgreSQL.
