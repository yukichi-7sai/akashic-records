import { createHash, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';

const client = z.strictObject({
  tokenFile: z.string().min(1),
  read: z.array(z.string()).default([]),
  write: z.array(z.string()).default([])
}).refine(value => value.read.length + value.write.length > 0);
const config = z.strictObject({
  clients: z.array(client).min(1).max(64),
  allowedOrigins: z.array(z.string()).default([])
});
const tokenFormat = /^[a-zA-Z0-9._~+/-]{32,512}={0,2}$/u;
const hash = token => createHash('sha256').update(token).digest();

function readFile(path, secret) {
  const before = lstatSync(path);
  if (!before.isFile() || before.nlink !== 1) throw new Error();
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== before.dev || stat.ino !== before.ino ||
        stat.size > (secret ? 1024 : 65536)) throw new Error();
    if (typeof process.getuid === 'function' &&
        (stat.uid !== process.getuid() || (stat.mode & (secret ? 0o077 : 0o022)))) throw new Error();
    return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd));
  } finally { closeSync(fd); }
}

// Resolve grants once at startup. Only hashes and already scoped sessions survive.
export function loadHttpAccess(backend, { httpConfig, tokenFile, read = [], write = [] }) {
  try {
    if (httpConfig !== undefined && (tokenFile !== undefined || read.length || write.length)) throw new Error();
    const base = httpConfig === undefined ? process.cwd() : dirname(resolve(httpConfig));
    const settings = config.parse(httpConfig === undefined
      ? { clients: [{ tokenFile, read, write }] }
      : JSON.parse(readFile(httpConfig, false)));
    const origins = new Map();
    for (const value of settings.allowedOrigins) {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.origin !== value) throw new Error();
      origins.set(url.host, value);
    }
    const clients = [];
    for (const { tokenFile, read, write } of settings.clients) {
      const token = readFile(resolve(base, tokenFile), true).trim();
      if (!tokenFormat.test(token)) throw new Error();
      const digest = hash(token);
      if (clients.some(c => timingSafeEqual(digest, c.digest))) throw new Error();
      clients.push({ digest, session: backend.session({ read, write }) });
    }
    return { clients, origins };
  } catch {
    // Neither JSON parser diagnostics nor filesystem exceptions belong in logs.
    throw new Error('Invalid HTTP configuration, permissions or token file');
  }
}

export function authenticate(clients, authorization) {
  if (authorization?.length !== 1) return;
  const match = /^Bearer ([^\s]+)$/iu.exec(authorization[0]);
  if (!match || !tokenFormat.test(match[1])) return;
  const digest = hash(match[1]);
  let authorized;
  for (const client of clients) {
    if (timingSafeEqual(digest, client.digest)) authorized = client;
  }
  return authorized;
}
