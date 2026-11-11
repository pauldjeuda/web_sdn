import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

async function requestJson(response) {
  const body = await response.json();
  expect(response.ok(), JSON.stringify(body)).toBeTruthy();
  return body;
}

function saveCurrentPassword(password) {
  const envPath = resolve('.env');
  const content = readFileSync(envPath, 'utf8');
  const line = `E2E_ADMIN_PASSWORD=${password}`;
  const updated = /^E2E_ADMIN_PASSWORD=.*$/m.test(content)
    ? content.replace(/^E2E_ADMIN_PASSWORD=.*$/m, line)
    : `${content.trimEnd()}\n${line}\n`;
  writeFileSync(envPath, updated);
}

test('ajoute vm7, isole sa connectivité, annule et vérifie l’audit', async ({ page }) => {
  const email = process.env.E2E_ADMIN_EMAIL ?? 'admin@sdn.local';
  const initialPassword = process.env.E2E_ADMIN_PASSWORD ?? process.env.ADMIN_INITIAL_PASSWORD;
  expect(initialPassword, 'ADMIN_INITIAL_PASSWORD doit exister dans .env').toBeTruthy();
  await page.goto('/');

  const loginEmail = page.getByLabel('Adresse e-mail');
  const passwordGate = page.getByRole('heading', { name: 'Choisissez un nouveau mot de passe.' });
  const dashboardHeading = page.getByRole('heading', { name: /Bonjour,/ });
  const readyScreen = async () => (await loginEmail.isVisible()) || (await passwordGate.isVisible()) || (await dashboardHeading.isVisible());
  await expect.poll(readyScreen, { timeout: 15_000 }).toBe(true);
  if (await loginEmail.isVisible()) {
    await loginEmail.fill(email);
    await page.getByLabel('Mot de passe').fill(initialPassword);
    await page.getByRole('button', { name: 'Se connecter' }).click();
  }

  await expect.poll(async () => (await passwordGate.isVisible()) || (await dashboardHeading.isVisible()), { timeout: 15_000 }).toBe(true);
  if (await passwordGate.isVisible()) {
    const replacement = `${randomBytes(24).toString('base64url')}A!`;
    await page.getByLabel('Mot de passe actuel').fill(initialPassword);
    await page.getByLabel('Nouveau mot de passe').fill(replacement);
    await page.getByRole('button', { name: 'Enregistrer le nouveau mot de passe' }).click();
    await expect(dashboardHeading).toBeVisible();
    saveCurrentPassword(replacement);
  }
  await expect(dashboardHeading).toBeVisible();

  const topology = await requestJson(await page.request.get('/api/v1/topology'));
  expect(topology.switches).toHaveLength(3);
  expect(topology.machines).toHaveLength(6);
  expect(topology.machines.some((machine) => machine.nom === 'vm7')).toBe(false);

  await page.getByRole('button', { name: /Machines/ }).click();
  await page.getByLabel('Nom', { exact: true }).fill('vm7');
  await page.locator('#machine-creation select').selectOption(topology.switches[0].id);
  await page.getByRole('button', { name: 'Créer la machine' }).click();

  let created;
  await expect.poll(async () => {
    const current = await requestJson(await page.request.get('/api/v1/topology'));
    created = current.machines.find((machine) => machine.nom === 'vm7');
    return created?.statut_sync;
  }, { timeout: 25_000, intervals: [250, 500, 1000] }).toBe('applique');
  expect(created?.etat).toBe('demarree');
  const before = await requestJson(await page.request.get(`/api/v1/connectivity/probe?src=${created.id}&dst=vm3`));
  expect(before.allowed).toBe(true);

  await page.getByRole('button', { name: /Modèles/ }).click();
  await page.getByLabel('Machine à isoler').selectOption(created.id);
  await page.getByRole('button', { name: 'Prévisualiser' }).click();
  await expect(page.getByRole('heading', { name: /relations réseau modifiées/ })).toBeVisible();
  await expect(page.locator('.impact-list').getByText('autorisé').first()).toBeVisible();
  const beforePolicyOperations = await requestJson(await page.request.get('/api/v1/operations'));
  const priorPolicyIds = new Set(beforePolicyOperations.items.map((item) => item.id));
  await page.getByRole('button', { name: 'Appliquer l’isolation' }).click();

  let appliedPolicy;
  await expect.poll(async () => {
    const result = await requestJson(await page.request.get('/api/v1/operations'));
    appliedPolicy = result.items.find((item) => item.type === 'appliquer_modele' && !priorPolicyIds.has(item.id));
    return appliedPolicy?.statut;
  }, { timeout: 30_000, intervals: [250, 500, 1000] }).toBe('appliquee');
  const isolated = await requestJson(await page.request.get(`/api/v1/connectivity/probe?src=${created.id}&dst=vm3`));
  expect(isolated.allowed).toBe(false);

  await page.getByRole('button', { name: /Opérations/ }).click();
  await page.getByRole('row').filter({ hasText: appliedPolicy.id.slice(0, 8) }).getByRole('button', { name: 'Annuler' }).click();
  let rollback;
  await expect.poll(async () => {
    const result = await requestJson(await page.request.get('/api/v1/operations'));
    rollback = result.items.find((item) => item.type === 'annuler' && item.operation_parente_id === appliedPolicy.id);
    return rollback?.statut;
  }, { timeout: 30_000, intervals: [250, 500, 1000] }).toBe('appliquee');
  const restored = await requestJson(await page.request.get(`/api/v1/connectivity/probe?src=${created.id}&dst=vm3`));
  expect(restored.allowed).toBe(true);

  const csrf = await requestJson(await page.request.get('/api/v1/auth/csrf'));
  const fault = await requestJson(await page.request.post('/api/v1/simulator/faults', {
    headers: { 'x-csrf-token': csrf.csrfToken },
    data: { kind: 'fail_next', params: { target: 'putFlow', count: 1 } },
  }));
  try {
    const beforeFaultOperations = await requestJson(await page.request.get('/api/v1/operations'));
    const priorFaultOperationIds = new Set(beforeFaultOperations.items.map((item) => item.id));
    await page.getByRole('button', { name: /Modèles/ }).click();
    await page.getByLabel('Machine à isoler').selectOption(created.id);
    await page.getByRole('button', { name: 'Prévisualiser' }).click();
    await page.getByRole('button', { name: 'Appliquer l’isolation' }).click();
    let compensated;
    await expect.poll(async () => {
      const result = await requestJson(await page.request.get('/api/v1/operations'));
      compensated = result.items.find((item) => item.type === 'appliquer_modele' && !priorFaultOperationIds.has(item.id));
      return compensated?.statut;
    }, { timeout: 30_000, intervals: [250, 500, 1000] }).toBe('annulee');
    const afterFailure = await requestJson(await page.request.get(`/api/v1/connectivity/probe?src=${created.id}&dst=vm3`));
    expect(afterFailure.allowed).toBe(true);
  } finally {
    const cleanupCsrf = await requestJson(await page.request.get('/api/v1/auth/csrf'));
    const removeFault = await page.request.delete(`/api/v1/simulator/faults/${fault.id}`, { headers: { 'x-csrf-token': cleanupCsrf.csrfToken } });
    expect(removeFault.status()).toBe(204);
  }

  await page.getByRole('button', { name: /Journal d’audit/ }).click();
  await page.getByRole('button', { name: 'Vérifier la chaîne' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Chaîne valide' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('isolation-audit.png'), fullPage: true });
});
