import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1400, height: 1000 } });

/** Nettoyage même en cas d'échec : retire les modèles de limitation laissés par le test. */
test.afterEach(async ({ page }) => {
  const list = await (await page.request.get('/api/v1/policies/instances'))
    .json()
    .catch(() => ({ items: [] }));
  for (const item of list.items.filter(
    (entry) => entry.code === 'limitation_debit' && entry.meters?.[0]?.rate_kbps === 1500,
  )) {
    const csrf = await (await page.request.get('/api/v1/auth/csrf')).json();
    await page.request.fetch(`/api/v1/policies/instances/${item.instance_id}`, {
      method: 'DELETE',
      headers: { 'x-csrf-token': csrf.csrfToken, 'idempotency-key': crypto.randomUUID() },
    });
  }
});

test('CU6 limitation de débit depuis l’interface : aperçu, application, retrait', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Adresse e-mail').fill(process.env.E2E_ADMIN_EMAIL ?? 'admin@sdn.local');
  await page
    .getByLabel('Mot de passe')
    .fill(process.env.E2E_ADMIN_PASSWORD ?? process.env.ADMIN_INITIAL_PASSWORD);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('heading', { name: /Bonjour,/ })).toBeVisible();
  await page.getByRole('button', { name: /Modèles/ }).click();
  await expect(page.getByRole('heading', { name: 'Modèles de politiques' })).toBeVisible();
  await expect(page.getByRole('tab')).toHaveCount(3);

  await page.getByRole('tab', { name: 'Limitation de débit' }).click();
  await page.getByLabel('Débit maximal (kbit/s)').fill('1500');
  await page.getByRole('button', { name: 'Prévisualiser' }).click();
  await expect(page.getByText('Meter OpenFlow : 1500 kbit/s.')).toBeVisible();
  await page.getByRole('button', { name: 'Appliquer la limitation' }).click();
  await expect(page.getByText('Modèle appliqué.')).toBeVisible({ timeout: 25_000 });
  const row = page.locator('tr', { hasText: '1500 kbit/s' }).first();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Retirer' }).click();
  await expect(page.getByText('Modèle retiré.')).toBeVisible({ timeout: 25_000 });
  await expect(page.locator('tr', { hasText: '1500 kbit/s' })).toHaveCount(0);
});
