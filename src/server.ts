import Fastify from "fastify";
import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { resolve } from "node:path";
import argon2 from "argon2";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { db, audit } from "./database.js";

const app = Fastify({ logger: true, bodyLimit: 16_384 });
const PORT = Number(process.env.PORT ?? 3000);
const COOKIE_NAME = "cuba_session";
const SESSION_DAYS = 14;
const secureCookie = process.env.NODE_ENV === "production";

await app.register(cookie);
await app.register(fastifyStatic, { root: resolve("public"), prefix: "/" });

type AccountRow = { id: string; email: string; created_at: string };
type CharacterRow = { id: string; display_name: string; province_id: string; locality_id: string };

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const now = () => new Date().toISOString();

function getSession(token?: string) {
  if (!token) return null;
  const row = db.prepare(`
    SELECT a.id, a.email, a.created_at
    FROM sessions s JOIN accounts a ON a.id = s.account_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).get(hashToken(token), now()) as AccountRow | undefined;
  if (!row) return null;
  const character = db.prepare("SELECT id, display_name, province_id, locality_id FROM characters WHERE account_id = ?")
    .get(row.id) as CharacterRow | undefined;
  return { account: { id: row.id, email: row.email, createdAt: row.created_at }, character: character ?? null };
}

function issueSession(reply: any, accountId: string) {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString();
  db.prepare("INSERT INTO sessions (token_hash, account_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
    .run(hashToken(token), accountId, expires, now());
  reply.setCookie(COOKIE_NAME, token, {
    path: "/", httpOnly: true, secure: secureCookie, sameSite: "lax",
    expires: new Date(expires)
  });
  return getSession(token);
}

app.get("/api/health", async () => ({ ok: true, service: "cuba-sistema-api", version: "0.1.0" }));

app.post<{ Body: { email?: string; password?: string } }>("/api/auth/register", async (request, reply) => {
  const email = String(request.body?.email ?? "").trim().toLowerCase();
  const password = String(request.body?.password ?? "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)
    return reply.code(400).send({ error: "Introduce un correo válido." });
  if (password.length < 10 || password.length > 128)
    return reply.code(400).send({ error: "La contraseña debe tener entre 10 y 128 caracteres." });
  if (db.prepare("SELECT 1 FROM accounts WHERE email = ?").get(email))
    return reply.code(409).send({ error: "Ya existe una cuenta con ese correo." });

  const accountId = randomUUID();
  const characterId = randomUUID();
  const passwordHash = await argon2.hash(password);
  const timestamp = now();
  const create = db.transaction(() => {
    db.prepare("INSERT INTO accounts (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)")
      .run(accountId, email, passwordHash, timestamp);
    db.prepare("INSERT INTO characters (id, account_id, display_name, province_id, locality_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(characterId, accountId, "Nuevo ciudadano", "la-habana", "centro-habana", timestamp);
    audit(accountId, "account.registered");
    audit(accountId, "character.created", { characterId });
  });
  try { create(); } catch (error) {
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo crear la cuenta. Comprueba si el correo ya está registrado." });
  }
  const session = issueSession(reply, accountId);
  return reply.code(201).send(session);
});

app.post<{ Body: { email?: string; password?: string } }>("/api/auth/login", async (request, reply) => {
  const email = String(request.body?.email ?? "").trim().toLowerCase();
  const password = String(request.body?.password ?? "");
  const row = db.prepare("SELECT id, password_hash FROM accounts WHERE email = ?").get(email) as
    { id: string; password_hash: string } | undefined;
  if (!row || !(await argon2.verify(row.password_hash, password)))
    return reply.code(401).send({ error: "Correo o contraseña incorrectos." });
  const session = issueSession(reply, row.id);
  audit(row.id, "account.login");
  return session;
});

app.get("/api/auth/me", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  return session;
});

app.post("/api/auth/logout", async (request, reply) => {
  const token = request.cookies[COOKIE_NAME];
  if (token) {
    const session = getSession(token);
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
    if (session) audit(session.account.id, "account.logout");
  }
  reply.clearCookie(COOKIE_NAME, { path: "/" });
  return { ok: true };
});

app.patch<{ Body: { displayName?: string } }>("/api/character", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const displayName = String(request.body?.displayName ?? "").trim();
  if (displayName.length < 3 || displayName.length > 24)
    return reply.code(400).send({ error: "El nombre debe tener entre 3 y 24 caracteres." });
  db.prepare("UPDATE characters SET display_name = ? WHERE account_id = ?")
    .run(displayName, session.account.id);
  audit(session.account.id, "character.renamed");
  return getSession(request.cookies[COOKIE_NAME]);
});

app.get("/api/world/summary", async (request, reply) => {
  if (!getSession(request.cookies[COOKIE_NAME]))
    return reply.code(401).send({ error: "Inicia sesión para continuar." });
  return {
    country: "CUBA: SISTEMA",
    status: "prototipo",
    provinces: 16,
    activePlayers: 0,
    message: "El mundo compartido se activará progresivamente."
  };
});


app.get("/api/world/provinces", async (request, reply) => {
  if (!getSession(request.cookies[COOKIE_NAME]))
    return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const { PROVINCES } = await import("./world-data.js");
  return { country: "CUBA: SISTEMA", provinceCount: PROVINCES.length, provinces: PROVINCES };
});

app.get("/api/world/location", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const { findLocality } = await import("./world-data.js");
  const character = session.character;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });
  const place = findLocality(character.province_id, character.locality_id);
  if (!place) return reply.code(500).send({ error: "La ubicación guardada no existe en el catálogo." });
  return { province: place.province, locality: place.locality };
});

app.post<{ Body: { provinceId?: string; localityId?: string } }>("/api/world/location", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const provinceId = String(request.body?.provinceId ?? "");
  const localityId = String(request.body?.localityId ?? "");
  const { findLocality } = await import("./world-data.js");
  const destination = findLocality(provinceId, localityId);
  if (!destination) return reply.code(400).send({ error: "La provincia o localidad seleccionada no existe." });
  db.prepare("UPDATE characters SET province_id = ?, locality_id = ? WHERE account_id = ?")
    .run(provinceId, localityId, session.account.id);
  audit(session.account.id, "world.location_changed", { provinceId, localityId });
  return { ok: true, province: destination.province, locality: destination.locality,
    note: "Cambio de ubicación de prototipo; el transporte con duración y rutas se implementará en la siguiente iteración." };
});

app.setNotFoundHandler((request, reply) => {
  if (request.url.startsWith("/api/")) return reply.code(404).send({ error: "Ruta API inexistente." });
  return reply.code(404).type("text/plain").send("No encontrado");
});

try {
  await app.listen({ port: PORT, host: "0.0.0.0" });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
