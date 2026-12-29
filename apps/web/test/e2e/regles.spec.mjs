import { expect, test } from '@playwright/test';

async function mutation(page, method, path, data) {
  const csrf = await (await page.request.get('/api/v1/auth/csrf')).json();
  return page.request.fetch(`/api/v1${path}`, {
    method,
    data,
    headers: { 'x-csrf-token': csrf.csrfToken, 'idempotency-key': crypto.randomUUID() },
  });
}
test.use({ viewport: { width: 1400, height: 1000 } });

let flowName;
test.afterEach(async ({ page }) => {
  const list = await (await page.request.get('/api/v1/flows')).json().catch(() => ({ items: [] }));
  for (const flow of list.items.filter((item) => item.nom === flowName))
    await mutation(page, 'DELETE', `/flows/${flow.id}`);
});

test('CU5 règle guidée : qui → vers qui → quoi faire, aperçu, brouillon, application, retrait', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Adresse e-mail').fill(process.env.E2E_ADMIN_EMAIL ?? 'admin@sdn.local');
  await page
    .getByLabel('Mot de passe')
    .fill(process.env.E2E_ADMIN_PASSWORD ?? process.env.ADMIN_INITIAL_PASSWORD);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('heading', { name: /Bonjour,/ })).toBeVisible();
  await page
    .locator('nav')
    .getByRole('button', { name: /Règles/ })
    .click();
  await expect(page.getByRole('heading', { name: 'Nouvelle règle de circulation' })).toBeVisible();

  // Une règle trop large (bloquer tout) est refusée par l'aperçu : la gestion ne doit jamais être coupée (RG5).
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Créer le brouillon' })).toBeDisabled();

  // Cible précise : une machine vers toutes, TCP 5001, bloquer.
  const options = await page.getByLabel('Machine source').locator('option').allTextContents();
  test.skip(options.length < 2, 'aucune machine avec adresse IP');
  await page.getByLabel('Machine source').selectOption({ index: 1 });
  await page.getByLabel('Protocole').selectOption('tcp');
  await page.getByLabel('Port de destination').fill('5001');
  await page.getByLabel('Priorité').fill('321');
  await expect(page.getByText('Aperçu d’impact')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Créer le brouillon' })).toBeEnabled();
  await page.getByRole('button', { name: 'Créer le brouillon' }).click();
  await expect(page.getByText('Brouillon créé')).toBeVisible();

  const row = page.locator('tr', { hasText: 'tcp-5001-bloquer' }).first();
  await expect(row.getByText('Brouillon')).toBeVisible();
  flowName = (await row.locator('b').textContent()) ?? undefined;
  await row.getByRole('button', { name: 'Appliquer' }).click();
  await expect(page.getByText(/est appliquée/)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('tr', { hasText: flowName }).getByText('Appliquée')).toBeVisible();
  await expect(page.locator('tr', { hasText: flowName }).getByText('Synchronisée')).toBeVisible();

  await page.locator('tr', { hasText: flowName }).getByRole('button', { name: 'Retirer' }).click();
  await expect(page.getByText(/est retirée/)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('tr', { hasText: flowName })).toHaveCount(0);
});
