import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type Server } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdapterClient } from '../src/adapter-client.js';

const root = resolve(import.meta.dirname, '../../..');
const token = 'jeton-de-test-0123456789';
let dir = '';
let server: Server;
let port = 0;
const tls = () => ({
  ca: join(dir, 'ca.crt'),
  cert: join(dir, 'platform.crt'),
  key: join(dir, 'platform.key'),
});

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sdn-mtls-'));
  execFileSync('bash', [join(root, 'scripts/real/gen-certs.sh'), dir], { stdio: 'ignore' });
  server = createServer(
    {
      key: readFileSync(join(dir, 'agent.key')),
      cert: readFileSync(join(dir, 'agent.crt')),
      ca: readFileSync(join(dir, 'ca.crt')),
      requestCert: true,
      rejectUnauthorized: true,
    },
    (req, res) => {
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401).end();
        return;
      }
      if (req.url === '/vide') {
        res.writeHead(204).end();
        return;
      }
      if (req.url === '/lent') {
        setTimeout(() => res.writeHead(200).end('{}'), 500);
        return;
      }
      if (req.url === '/ko') {
        res.writeHead(404).end('{"code":"NOT_FOUND"}');
        return;
      }
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            methode: req.method,
            corps: body,
            client: (
              req.socket as unknown as { getPeerCertificate(): { subject: { CN: string } } }
            ).getPeerCertificate().subject.CN,
          }),
        );
      });
    },
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('client des adaptateurs en mTLS', () => {
  it('présente le certificat client, vérifie le serveur et transmet le jeton', async () => {
    const client = new AdapterClient(`https://localhost:${port}`, {
      token,
      timeoutMs: 3000,
      tls: tls(),
    });
    const answer = await client.request<{ methode: string; corps: string; client: string }>('/x', {
      method: 'PUT',
      body: '{"a":1}',
    });
    expect(answer).toEqual({ methode: 'PUT', corps: '{"a":1}', client: 'sdn-platform' });
  });
  it('refuse un serveur dont le certificat n’est pas signé par la CA configurée', async () => {
    const other = mkdtempSync(join(tmpdir(), 'sdn-mtls-autre-'));
    try {
      execFileSync('bash', [join(root, 'scripts/real/gen-certs.sh'), other], { stdio: 'ignore' });
      const client = new AdapterClient(`https://localhost:${port}`, {
        token,
        timeoutMs: 3000,
        tls: {
          ca: join(other, 'ca.crt'),
          cert: join(other, 'platform.crt'),
          key: join(other, 'platform.key'),
        },
      });
      await expect(client.request('/x')).rejects.toThrow();
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  }, 30_000);
  it('sans certificat client la connexion est rejetée par le serveur', async () => {
    const insecure = new AdapterClient(`https://localhost:${port}`, {
      token,
      timeoutMs: 3000,
      tls: { ...tls(), cert: join(dir, 'agent.crt'), key: join(dir, 'agent.key') },
    });
    // Le certificat agent n'a que l'usage serveur : le serveur de test exige un certificat client valide pour l'usage clientAuth.
    await expect(insecure.request('/x')).rejects.toThrow();
  });
  it('un mauvais jeton donne ADAPTER_401, un 204 donne undefined, un 404 donne ADAPTER_404', async () => {
    const wrong = new AdapterClient(`https://localhost:${port}`, {
      token: 'mauvais-jeton-0000000000',
      timeoutMs: 3000,
      tls: tls(),
    });
    await expect(wrong.request('/x')).rejects.toThrow('ADAPTER_401');
    const client = new AdapterClient(`https://localhost:${port}`, {
      token,
      timeoutMs: 3000,
      tls: tls(),
    });
    expect(await client.request('/vide')).toBeUndefined();
    await expect(client.request('/ko')).rejects.toThrow('ADAPTER_404');
  });
  it('applique le délai maximal', async () => {
    const client = new AdapterClient(`https://localhost:${port}`, {
      token,
      timeoutMs: 100,
      tls: tls(),
    });
    await expect(client.request('/lent')).rejects.toThrow('ADAPTER_TIMEOUT');
  });
  it('refuse le mTLS sur une URL http et reste utilisable en http simple (simulateur)', async () => {
    expect(
      () => new AdapterClient('http://localhost:1', { token, timeoutMs: 100, tls: tls() }),
    ).toThrow('ADAPTER_TLS_REQUIRES_HTTPS');
    const plain = createHttpServer((_req, res) => {
      res.writeHead(200).end('{"ok":true}');
    });
    await new Promise<void>((done) => plain.listen(0, '127.0.0.1', done));
    try {
      expect(
        await new AdapterClient(`http://127.0.0.1:${(plain.address() as AddressInfo).port}`, {
          token,
          timeoutMs: 1000,
        }).request('/'),
      ).toEqual({ ok: true });
    } finally {
      plain.close();
    }
  });
});
