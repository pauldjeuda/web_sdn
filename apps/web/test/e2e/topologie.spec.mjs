import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';

async function json(response) { const body = await response.json(); expect(response.ok(), JSON.stringify(body)).toBeTruthy(); return body; }
async function mutation(page, method, path, data) {
  const csrf = await json(await page.request.get('/api/v1/auth/csrf'));
  return page.request.fetch(`/api/v1${path}`, { method, data, headers: { 'x-csrf-token': csrf.csrfToken, 'idempotency-key': crypto.randomUUID() } });
}

test.use({ viewport: { width: 1400, height: 1000 } });

let createdName;
/** Attend que la carte ait fini de se recadrer (animation) avant de viser un élément avec la souris. */
async function stableBox(locator) {
  let previous = '';
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const box = await locator.boundingBox(); const key = JSON.stringify(box);
    if (box && key === previous) return box;
    previous = key; await locator.page().waitForTimeout(250);
  }
  throw new Error('Position instable');
}
/** Nettoyage même en cas d'échec : retire les liens puis le switch créés par le test. */
test.afterEach(async ({ page }) => {
  if (!createdName) return;
  const topology = await (await page.request.get('/api/v1/topology')).json().catch(() => null);
  const sw = topology?.switches?.find((item) => item.nom === createdName);
  if (!sw) return;
  const links = (await (await page.request.get('/api/v1/topology/links')).json()).items.filter((item) => item.extremite_a_id === sw.id || item.extremite_b_id === sw.id);
  for (const link of links) {
    const reply = await mutation(page, 'DELETE', `/topology/links/${link.id}`);
    if (reply.status() === 202) await expect.poll(async () => (await (await page.request.get('/api/v1/topology/links')).json()).items.some((item) => item.id === link.id), { timeout: 20_000 }).toBe(false);
  }
  await mutation(page, 'DELETE', `/topology/switches/${sw.id}`);
});

test('édite la topologie : carte React Flow, câblage glisser-déposer, console factice, suppression', async ({ page }) => {
  const cspErrors = [];
  page.on('console', (message) => { if (/content security policy/i.test(message.text())) cspErrors.push(message.text()); });
  await page.goto('/');
  await page.getByLabel('Adresse e-mail').fill(process.env.E2E_ADMIN_EMAIL ?? 'admin@sdn.local');
  await page.getByLabel('Mot de passe').fill(process.env.E2E_ADMIN_PASSWORD ?? process.env.ADMIN_INITIAL_PASSWORD);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('heading', { name: /Bonjour,/ })).toBeVisible();

  await page.getByRole('button', { name: /Topologie/ }).click();
  await expect(page.getByRole('heading', { name: 'Topologie', level: 1 })).toBeVisible();
  const s3 = page.locator('.react-flow__node', { hasText: 's3' }).first();
  await expect(s3).toBeVisible();
  await expect(page.locator('.react-flow__minimap')).toBeVisible();
  await expect(page.locator('.react-flow__node-machine').first()).toBeVisible();

  // Ajout d'un switch par la barre d'outils.
  const name = `e2e-${randomBytes(3).toString('hex')}`; createdName = name;
  await page.getByLabel('Nouveau switch').fill(name);
  await page.getByRole('button', { name: 'Ajouter', exact: true }).click();
  const created = page.locator('.react-flow__node-switch', { hasText: name });
  await expect(created).toBeVisible({ timeout: 20_000 });
  await expect(created).toContainText('Actif', { timeout: 20_000 });

  // Câblage par glisser-déposer : nouveau switch → s3.
  // La carte se recentre et se rafraîchit en direct : on retente le geste (position relue à chaque essai) plutôt que de supposer une carte immobile.
  const linksBefore = (await json(await page.request.get('/api/v1/topology/links'))).total;
  let linked = false;
  for (let attempt = 0; attempt < 4 && !linked; attempt += 1) {
    const from = await stableBox(created.locator('.react-flow__handle.source').first());
    const to = await stableBox(s3.locator('.react-flow__handle.target').first());
    expect(from && to).toBeTruthy();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2 - 20, to.y + to.height / 2, { steps: 12 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 4 });
    await page.mouse.up();
    try {
      await expect.poll(async () => (await json(await page.request.get('/api/v1/topology/links'))).total, { timeout: 8_000 }).toBeGreaterThan(linksBefore);
      linked = true;
    } catch { await page.waitForTimeout(500); }
  }
  expect(linked, 'le glisser-déposer crée un lien').toBe(true);
  const links = (await json(await page.request.get('/api/v1/topology/links'))).items;
  const topology = await json(await page.request.get('/api/v1/topology'));
  const newSwitch = topology.switches.find((item) => item.nom === name);
  const newLink = links.find((item) => item.extremite_a_id === newSwitch.id || item.extremite_b_id === newSwitch.id);
  expect(newLink, 'le lien créé par glisser-déposer existe').toBeTruthy();

  // Console factice explicite (pas de 409 trompeur).
  await page.locator('.react-flow__node-machine', { hasText: 'vm1' }).first().click();
  await page.getByRole('button', { name: 'Console', exact: true }).click();
  await expect(page.getByText('Console factice.')).toBeVisible();
  await page.getByRole('button', { name: 'Fermer la console' }).click();

  // Auto-disposition : positions enregistrées côté serveur.
  await page.getByRole('button', { name: 'Auto-disposition' }).click();
  await expect.poll(async () => (await json(await page.request.get('/api/v1/topology'))).switches.find((item) => item.nom === 's1').ui_position, { timeout: 10_000 }).not.toBeNull();

  // Nettoyage : suppression du lien par l'API, du switch par l'interface (confirmation).
  const removeLink = await mutation(page, 'DELETE', `/topology/links/${newLink.id}`);
  expect(removeLink.status()).toBe(202);
  await expect.poll(async () => (await json(await page.request.get('/api/v1/topology/links'))).items.some((item) => item.id === newLink.id), { timeout: 20_000 }).toBe(false);
  page.once('dialog', (dialog) => void dialog.accept());
  await created.click();
  await page.getByRole('button', { name: 'Supprimer le switch' }).click();
  await expect(page.locator('.react-flow__node-switch', { hasText: name })).toHaveCount(0, { timeout: 20_000 });
  expect(cspErrors, 'aucune violation de CSP').toEqual([]);
});
