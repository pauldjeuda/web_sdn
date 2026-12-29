import { expect, test } from '@playwright/test';

test('RESSOURCES : tout s’installe depuis l’interface, sans terminal', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Adresse e-mail').fill(process.env.E2E_ADMIN_EMAIL ?? 'admin@sdn.local');
  await page
    .getByLabel('Mot de passe')
    .fill(process.env.E2E_ADMIN_PASSWORD ?? process.env.ADMIN_INITIAL_PASSWORD);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.locator('nav').getByRole('button', { name: 'Ressources' }).click();
  await expect(page.getByRole('heading', { name: 'Ressources', exact: true })).toBeVisible();
  await page
    .getByText(/ressource\(s\) à installer|L’hôte est prêt/)
    .first()
    .waitFor();
  const install = page.getByRole('button', { name: 'Tout installer et configurer' });
  if (await install.count()) {
    await install.click();
    await expect(page.getByText('Mise en place en cours…')).toBeVisible();
  }
  await expect(page.getByRole('heading', { name: 'L’hôte est prêt.' })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole('button', { name: 'Redémarrer Open vSwitch' }).click();
  await expect(page.getByRole('heading', { name: /Dernière action : Terminé/ })).toBeVisible({
    timeout: 15_000,
  });
});
