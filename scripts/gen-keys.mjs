import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, existsSync, writeFileSync, chmodSync } from 'node:fs';
import { resolve } from 'node:path';

const directory = resolve('keys');
const privatePath = resolve(directory, 'jwt.key');
const publicPath = resolve(directory, 'jwt.pub');
if (!existsSync(privatePath) || !existsSync(publicPath)) {
  mkdirSync(directory, { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  writeFileSync(privatePath, privateKey, { mode: 0o600 });
  writeFileSync(publicPath, publicKey, { mode: 0o644 });
  try {
    chmodSync(privatePath, 0o600);
  } catch {
    /* Windows ACLs replace POSIX modes. */
  }
  process.stdout.write('Clés JWT RSA-2048 créées dans keys/.\n');
} else process.stdout.write('Clés JWT existantes conservées.\n');
