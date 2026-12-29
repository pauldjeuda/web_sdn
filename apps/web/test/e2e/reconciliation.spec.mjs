import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1400, height: 1000 } });

const cleanup = { rule: null, sw: null, fault: null };
async function call(page, method, path, data) {
  const csrf = await (await page.request.get('/api/v1/auth/csrf')).json();
  return page.request.fetch(`/api/v1${path}`, {
    method,
    ...(data === undefined ? {} : { data }),
    headers: { 'x-csrf-token': csrf.csrfToken, 'idempotency-key': crypto.randomUUID() },
  });
}
async function untilApplied(page, id) {
  await expect
    .poll(async () => (await (await page.request.get(`/api/v1/operations/${id}`)).json()).statut, {
      timeout: 40_000,
    })
    .toBe('appliquee');
}
test.afterEach(async ({ page }) => {
  if (cleanup.fault)
    await call(page, 'DELETE', `/simulator/faults/${cleanup.fault}`).catch(() => undefined);
  if (cleanup.rule) {
    const r = await call(page, 'DELETE', `/flows/${cleanup.rule}`).catch(() => undefined);
    if (r?.status() === 202)
      await untilApplied(page, (await r.json()).operation_id).catch(() => undefined);
  }
  if (cleanup.sw)
    await call(page, 'DELETE', `/topology/switches/${cleanup.sw}`).catch(() => undefined);
  cleanup.rule = cleanup.sw = cleanup.fault = null;
});

test('CU8 règle désynchronisée : écart visible dans Règles, « Réappliquer » la resynchronise ; sélection dans la supervision', async ({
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
  const name = `e2e-rc-${Date.now().toString(36)}`.slice(0, 15);
  const sw = await call(page, 'POST', '/topology/switches', {
    hote_id: topology.hotes[0].id,
    nom: name,
  });
  expect(sw.status()).toBe(202);
  const swBody = await sw.json();
  cleanup.sw = swBody.switch_id;
  await untilApplied(page, swBody.operation_id);
  const ruleName = `rc-${Date.now().toString(36)}`;
  const rule = await call(page, 'POST', '/flows', {
    switch_id: swBody.switch_id,
    nom: ruleName,
    priorite: 300,
    table_id: 0,
    criteres: { ipv4_src: '10.55.0.1', ip_proto: 6, tcp_dst: 5001 },
    actions: [{ type: 'drop' }],
  });
  expect(rule.status()).toBe(201);
  const ruleBody = await rule.json();
  cleanup.rule = ruleBody.id;
  const apply = await call(page, 'POST', `/flows/${ruleBody.id}/apply`, {});
  await untilApplied(page, (await apply.json()).operation_id);
  const cookie = `0x53444E${ruleBody.id.toString(16).padStart(10, '0')}`;
  const fault = await call(page, 'POST', '/simulator/faults', {
    kind: 'drift_remove_flow',
    params: { switch: name, cookie },
  });
  expect(fault.status()).toBe(201);
  cleanup.fault = (await fault.json()).id;
  expect((await call(page, 'POST', '/reconciliation/run', {})).status()).toBe(202);

  await page
    .locator('nav')
    .getByRole('button', { name: /Supervision/ })
    .click();
  await expect(page.getByRole('checkbox', { name: `Corriger flow:${ruleBody.id}` })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole('button', { name: /Corriger la sélection \(0\)/ })).toBeDisabled();
  await page.getByRole('checkbox', { name: `Corriger flow:${ruleBody.id}` }).check();
  await expect(page.getByRole('button', { name: /Corriger la sélection \(1\)/ })).toBeEnabled();

  await page
    .locator('nav')
    .getByRole('button', { name: /Règles/ })
    .first()
    .click();
  const row = page.locator('tr', { hasText: ruleName });
  await expect(row).toContainText('Écart avec le réel', { timeout: 20_000 });
  await row.getByRole('button', { name: 'Réappliquer' }).click();
  await expect(page.getByText(`La règle « ${ruleName} » est réappliquée et vérifiée.`)).toBeVisible(
    { timeout: 40_000 },
  );
  await expect(row).toContainText('Synchronisée', { timeout: 20_000 });
  await expect(row.getByRole('button', { name: 'Réappliquer' })).toHaveCount(0);
});
