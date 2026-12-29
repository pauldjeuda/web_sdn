import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });

test('CU9 comptes : création, mot de passe affiché une fois, réinitialisation, suppression ; journal filtré et exporté', async ({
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
    .getByRole('button', { name: /Utilisateurs/ })
    .click();
  await expect(page.getByRole('heading', { name: 'Utilisateurs', level: 1 })).toBeVisible();
  const email = `e2e-${Date.now().toString(36)}@sdn.test`;
  await page.getByLabel('Nom').fill('Compte e2e');
  await page.getByLabel('Adresse e-mail').fill(email);
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  const secret = page.getByTestId('initial-password');
  await expect(secret).toBeVisible();
  const first = (await secret.textContent()) ?? '';
  expect(first.length).toBeGreaterThan(20);
  await page.getByRole('button', { name: 'J’ai transmis le mot de passe' }).click();
  await expect(secret).toHaveCount(0);
  const row = page.locator('tr', { hasText: email });
  await expect(row).toBeVisible();

  await row.getByRole('button', { name: 'Réinitialiser le mot de passe' }).click();
  await expect(secret).toBeVisible();
  const second = (await secret.textContent()) ?? '';
  expect(second).not.toBe(first);
  await page.getByRole('button', { name: 'J’ai transmis le mot de passe' }).click();

  await row.getByRole('button', { name: 'Supprimer' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.getByRole('button', { name: 'Supprimer définitivement' }).click();
  await expect(page.locator('tr', { hasText: email })).toHaveCount(0);

  await page
    .locator('nav')
    .getByRole('button', { name: /Journal/ })
    .click();
  await expect(page.getByRole('heading', { name: 'Journal d’audit', level: 1 })).toBeVisible();
  await page.getByLabel('Action (début)').fill('user.deleted');
  await page.getByRole('button', { name: 'Filtrer' }).click();
  await expect(page.locator('tbody tr').first()).toContainText('user.deleted');
  for (const cell of await page.locator('tbody tr td:nth-child(3)').allTextContents())
    expect(cell).toBe('user.deleted');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exporter en CSV' }).click();
  expect((await download).suggestedFilename()).toBe('journal-audit.csv');
  await expect(page.getByText(/signature HMAC-SHA256 [0-9a-f]{64}/)).toBeVisible();
  await page.getByRole('button', { name: 'Vérifier la chaîne' }).click();
  await expect(page.getByText(/Chaîne valide/)).toBeVisible();
});
