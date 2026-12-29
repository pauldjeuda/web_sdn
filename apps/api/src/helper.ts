/** Service privilégié (root) : écoute une socket Unix réservée au groupe de la plateforme et n'exécute que le catalogue. */
import { chmodSync, chownSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { LocalHost } from './resources/host.js';
import { createHelperServer } from './resources/helper.js';

const socket = process.env.HELPER_SOCKET ?? '/run/sdn/helper.sock';
const gid = process.env.HELPER_GID === undefined ? null : Number(process.env.HELPER_GID);
mkdirSync(dirname(socket), { recursive: true });
if (existsSync(socket)) unlinkSync(socket);
process.umask(0o077);
const server = createHelperServer(
  new LocalHost({ hypervisorDir: process.env.SDN_HYPERVISOR_DIR ?? '/opt/sdn/hypervisor' }),
);
server.requestTimeout = 0;
server.headersTimeout = 10_000;
server.listen(socket, () => {
  if (gid !== null && Number.isInteger(gid)) chownSync(socket, 0, gid);
  chmodSync(socket, 0o660);
  process.stdout.write(`Service privilégié prêt sur ${socket}\n`);
});
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
