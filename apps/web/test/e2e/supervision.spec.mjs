import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1400, height: 1000 } });

test('CU2/CU3 supervision : débits par lien et par port réels, aucune donnée factice, topologie en direct', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Adresse e-mail').fill(process.env.E2E_ADMIN_EMAIL ?? 'admin@sdn.local');
  await page
    .getByLabel('Mot de passe')
    .fill(process.env.E2E_ADMIN_PASSWORD ?? process.env.ADMIN_INITIAL_PASSWORD);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('heading', { name: /Bonjour,/ })).toBeVisible();
  // Le tableau de bord vient des vraies données : le nombre de machines est celui de la topologie.
  const topology = await (await page.request.get('/api/v1/topology')).json();
  await expect(page.getByText(`sur ${topology.machines.length} machine(s)`)).toBeVisible();

  await page
    .locator('nav')
    .getByRole('button', { name: /Supervision/ })
    .click();
  await expect(page.getByText('Temps réel actif')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('table', { name: 'Débit par lien' })).toBeVisible({
    timeout: 15_000,
  });
  const ports = page.getByRole('table', { name: 'Débit par port' });
  await expect(ports).toBeVisible();
  await expect(ports.locator('tbody tr').first()).toBeVisible();
  await expect(ports.getByText(/Machine vm\d/).first()).toBeVisible();
  // Les valeurs affichées sont des débits mesurés (kbit/s ou Mbit/s), jamais le 8,4 Mbps factice d'autrefois.
  await expect(ports.getByText(/kbit\/s|Mbit\/s/).first()).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText('8,4 Mbps')).toHaveCount(0);
});
