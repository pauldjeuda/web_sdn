import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';

async function json(response) {
  const body = await response.json();
  expect(response.ok(), JSON.stringify(body)).toBeTruthy();
  return body;
}
async function mutation(page, method, path, data) {
  const csrf = await json(await page.request.get('/api/v1/auth/csrf'));
  return page.request.fetch(`/api/v1${path}`, {
    method,
    data,
    headers: { 'x-csrf-token': csrf.csrfToken, 'idempotency-key': crypto.randomUUID() },
  });
}

test.use({ viewport: { width: 1400, height: 1000 } });

let createdName;
/** Attend que la carte ait fini de se recadrer (animation) avant de viser un élément avec la souris. */
async function stableBox(locator) {
  let previous = '';
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const box = await locator.boundingBox();
    const key = JSON.stringify(box);
    if (box && key === previous) return box;
    previous = key;
    await locator.page().waitForTimeout(250);
  }
  throw new Error('Position instable');
}
/** Nettoyage même en cas d'échec : retire les liens puis le switch créés par le test. */
test.afterEach(async ({ page }) => {
  if (!createdName) return;
  const topology = await (await page.request.get('/api/v1/topology')).json().catch(() => null);
  const sw = topology?.switches?.find((item) => item.nom === createdName);
  if (!sw) return;
  const vm = topology.machines.find((item) => item.nom === 'e2e-poste');
  if (vm) {
    expect((await mutation(page, 'DELETE', `/topology/machines/${vm.id}`)).status()).toBe(202);
    await expect
      .poll(
        async () =>
          (await (await page.request.get('/api/v1/topology')).json()).machines.some(
            (item) => item.id === vm.id,
          ),
        { timeout: 20_000 },
      )
      .toBe(false);
  }
  const links = (await (await page.request.get('/api/v1/topology/links')).json()).items.filter(
    (item) => item.extremite_a_id === sw.id || item.extremite_b_id === sw.id,
  );
  for (const link of links) {
    const reply = await mutation(page, 'DELETE', `/topology/links/${link.id}`);
    if (reply.status() === 202)
      await expect
        .poll(
          async () =>
            (await (await page.request.get('/api/v1/topology/links')).json()).items.some(
              (item) => item.id === link.id,
            ),
          { timeout: 20_000 },
        )
        .toBe(false);
  }
  await mutation(page, 'DELETE', `/topology/switches/${sw.id}`);
});

test('construit un réseau à la souris : palette, câbles, réglages, rebranchement, suppression', async ({
  page,
}) => {
  const cspErrors = [];
  page.on('console', (message) => {
    if (/content security policy/i.test(message.text())) cspErrors.push(message.text());
  });
  page.on('dialog', (dialog) => void dialog.accept());
  await page.goto('/');
  await page.getByLabel('Adresse e-mail').fill(process.env.E2E_ADMIN_EMAIL ?? 'admin@sdn.local');
  await page
    .getByLabel('Mot de passe')
    .fill(process.env.E2E_ADMIN_PASSWORD ?? process.env.ADMIN_INITIAL_PASSWORD);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('heading', { name: /Bonjour,/ })).toBeVisible();
  await page.getByRole('navigation').getByRole('button', { name: 'Topologie' }).click();
  await expect(page.getByRole('heading', { name: 'Topologie', level: 1 })).toBeVisible();
  await expect(page.locator('.react-flow__minimap')).toBeVisible();
  const node = (kind, name) =>
    page
      .locator(`.react-flow__node-${kind}`)
      .filter({ has: page.getByText(name, { exact: true }) });
  const panel = page.getByRole('complementary', { name: 'Configuration' });
  const topology = async () => json(await page.request.get('/api/v1/topology'));
  await expect(node('switch', 's3')).toBeVisible();

  // Glisser un switch depuis la palette : il apparaît où on le lâche, et y reste.
  const name = `e2e-${randomBytes(3).toString('hex')}`;
  createdName = name;
  await stableBox(node('switch', 's3'));
  const area = await page.locator('.map-canvas').boundingBox();
  const drop = { x: area.width * 0.6, y: area.height * 0.75 };
  await page
    .getByRole('toolbar')
    .getByRole('button', { name: /^Switch/ })
    .dragTo(page.locator('.map-canvas'), { targetPosition: drop });
  await panel.getByLabel('Nom').fill(name);
  await panel.getByRole('button', { name: 'Ajouter au réseau' }).click();
  await expect(panel.getByRole('status')).toContainText(`${name} est en place`, {
    timeout: 30_000,
  });
  const box = await stableBox(node('switch', name));
  expect(Math.abs(box.x + box.width / 2 - area.x - drop.x)).toBeLessThan(30);

  // Tirer la prise jaune d'un switch à l'autre crée le câble.
  const before = (await topology()).liens.length;
  const from = await stableBox(node('switch', name).locator('.react-flow__handle.source'));
  const to = await stableBox(node('switch', 's3').locator('.device-icon'));
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2 - 20, to.y + to.height / 2, { steps: 12 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(panel.getByRole('status')).toContainText('sont reliés', { timeout: 30_000 });
  expect((await topology()).liens.length).toBe(before + 1);

  // Un clic sur un modèle de machine ouvre ses réglages ; le gabarit fixe les ressources.
  await page.getByRole('button', { name: /^Poste léger/ }).click();
  await panel.getByLabel('Nom').fill('e2e-poste');
  await panel.getByLabel('Branchée sur').selectOption({ label: name });
  await panel.getByRole('button', { name: 'Ajouter au réseau' }).click();
  await expect(panel.getByRole('status')).toContainText('est démarrée et branchée', {
    timeout: 30_000,
  });
  expect((await topology()).machines.find((m) => m.nom === 'e2e-poste')).toMatchObject({
    vcpu: 1,
    memoire_mo: 1024,
  });

  // Console factice explicite, sans erreur parasite.
  await panel.getByRole('button', { name: 'Console', exact: true }).click();
  await expect(page.getByText('Console factice.')).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Fermer la console' }).click();

  // Outil Câble en deux clics : la machine démarrée est arrêtée, rebranchée puis redémarrée.
  await page.getByRole('button', { name: /^Câble/ }).click();
  await node('machine', 'e2e-poste').locator('.device-icon').click();
  await node('switch', 's3').locator('.device-icon').click();
  await expect(panel.getByRole('status')).toContainText('branchée sur s3 et redémarrée', {
    timeout: 45_000,
  });
  const after = await topology();
  expect(after.machines.find((m) => m.nom === 'e2e-poste')).toMatchObject({
    switch_id: after.switches.find((s) => s.nom === 's3').id,
    etat: 'demarree',
  });

  // Suppressions depuis le panneau.
  await node('machine', 'e2e-poste').locator('.device-icon').click();
  await panel.getByRole('button', { name: 'Supprimer la machine' }).click();
  await expect(node('machine', 'e2e-poste')).toHaveCount(0, { timeout: 30_000 });
  await node('switch', name).locator('.device-icon').click();
  await panel.getByRole('button', { name: 'Débrancher s3' }).click();
  await expect(panel.getByRole('status')).toContainText('supprimé', { timeout: 30_000 });
  await node('switch', name).locator('.device-icon').click();
  await panel.getByRole('button', { name: 'Supprimer le switch' }).click();
  await expect(node('switch', name)).toHaveCount(0, { timeout: 30_000 });

  await page.getByRole('button', { name: 'Auto-disposition' }).click();
  await expect
    .poll(async () => (await topology()).switches.find((item) => item.nom === 's1').ui_position, {
      timeout: 10_000,
    })
    .not.toBeNull();
  expect(cspErrors, 'aucune violation de CSP').toEqual([]);
});
