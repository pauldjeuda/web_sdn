import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1400, height: 1000 } });

const created = [];
test.afterEach(async ({ page }) => {
  for (const id of created.splice(0)) {
    const csrf = await (await page.request.get('/api/v1/auth/csrf')).json();
    await page.request
      .fetch(`/api/v1/topology/switches/${id}`, {
        method: 'DELETE',
        headers: { 'x-csrf-token': csrf.csrfToken, 'idempotency-key': crypto.randomUUID() },
      })
      .catch(() => undefined);
  }
});

test('CU7 annuler depuis l’interface : aperçu du plan, confirmation, état vérifié', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Adresse e-mail').fill(process.env.E2E_ADMIN_EMAIL ?? 'admin@sdn.local');
  await page
    .getByLabel('Mot de passe')
    .fill(process.env.E2E_ADMIN_PASSWORD ?? process.env.ADMIN_INITIAL_PASSWORD);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('heading', { name: /Bonjour,/ })).toBeVisible();

  const topology = await (await page.request.get('/api/v1/topology')).json();
  const csrf = await (await page.request.get('/api/v1/auth/csrf')).json();
  const name = `e2e-rb-${Date.now().toString(36)}`;
  const reply = await page.request.fetch('/api/v1/topology/switches', {
    method: 'POST',
    data: { hote_id: topology.hotes[0].id, nom: name },
    headers: { 'x-csrf-token': csrf.csrfToken, 'idempotency-key': crypto.randomUUID() },
  });
  expect(reply.status()).toBe(202);
  const body = await reply.json();
  created.push(body.switch_id);
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`/api/v1/operations/${body.operation_id}`)).json()).statut,
      { timeout: 30_000 },
    )
    .toBe('appliquee');

  await page.getByRole('button', { name: /Opérations/ }).click();
  await expect(page.getByRole('heading', { name: 'Opérations', exact: true })).toBeVisible();
  const row = page.locator('tr', { hasText: body.operation_id.slice(0, 8) });
  await row.getByRole('button', { name: 'Annuler' }).click();
  await expect(page.getByRole('heading', { name: 'Annuler cette opération' })).toBeVisible();
  await page.getByRole('button', { name: 'Confirmer l’annulation' }).click();
  await expect(page.getByText('Retour arrière effectué et vérifié.')).toBeVisible({
    timeout: 40_000,
  });
  await expect
    .poll(
      async () =>
        (await (await page.request.get('/api/v1/topology')).json()).switches.some(
          (s) => s.id === body.switch_id,
        ),
      { timeout: 15_000 },
    )
    .toBe(false);
  created.length = 0;
});
