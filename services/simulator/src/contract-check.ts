const controllerUrl = process.env.CONTROLLER_URL ?? 'http://127.0.0.1:9000/controller';
const infraUrl = process.env.INFRA_URL ?? 'http://127.0.0.1:9000/infra';
const token = process.env.ADAPTER_TOKEN ?? 'replace-this-development-token';
async function get(base: string, path: string): Promise<unknown> {
  const response = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}
const health = await get(controllerUrl, '/health') as { status?: string; openflow?: string };
if (health.status !== 'ok' || health.openflow !== '1.3') throw new Error('Contrat controller.health non respecté.');
const switches = await get(controllerUrl, '/switches');
if (!Array.isArray(switches)) throw new Error('Contrat controller.switches non respecté.');
const infraHealth = await get(infraUrl, '/health') as { status?: string; mode?: string };
if (infraHealth.status !== 'ok' || !infraHealth.mode) throw new Error('Contrat infra.health non respecté.');
const inspect = await get(infraUrl, '/inspect') as { bridges?: unknown[]; vms?: unknown[] };
if (!Array.isArray(inspect.bridges) || !Array.isArray(inspect.vms)) throw new Error('Contrat infra.inspect non respecté.');
process.stdout.write(`Contrat minimal valide : ${switches.length} switchs observés, ${inspect.vms.length} machines.\n`);
