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

test('supervise le réseau, crée une machine, applique une politique et vérifie l’audit', async ({
  page,
}) => {
  const email = process.env.E2E_ADMIN_EMAIL ?? 'admin@sdn.local';
  const initialPassword = process.env.E2E_ADMIN_PASSWORD ?? process.env.ADMIN_INITIAL_PASSWORD;
  expect(initialPassword, 'ADMIN_INITIAL_PASSWORD doit exister dans .env').toBeTruthy();
  await page.goto('/');

  const loginEmail = page.getByLabel('Adresse e-mail');
  const passwordGate = page.getByRole('heading', { name: 'Choisissez un nouveau mot de passe.' });
  const dashboardHeading = page.getByRole('heading', { name: /Bonjour,/ });
  const readyScreen = async () =>
    (await loginEmail.isVisible()) ||
    (await passwordGate.isVisible()) ||
    (await dashboardHeading.isVisible());
  await expect.poll(readyScreen, { timeout: 15_000 }).toBe(true);
  if (await loginEmail.isVisible()) {
    await loginEmail.fill(email);
    await page.getByLabel('Mot de passe').fill(initialPassword);
    await page.getByRole('button', { name: 'Se connecter' }).click();
  }

  await expect
    .poll(async () => (await passwordGate.isVisible()) || (await dashboardHeading.isVisible()), {
      timeout: 15_000,
    })
    .toBe(true);
  if (await passwordGate.isVisible()) {
    const replacement = `${randomBytes(24).toString('base64url')}A!`;
    await page.getByLabel('Mot de passe actuel').fill(initialPassword);
    await page.getByLabel('Nouveau mot de passe').fill(replacement);
    await page.getByRole('button', { name: 'Enregistrer le nouveau mot de passe' }).click();
    await expect(dashboardHeading).toBeVisible();
    saveCurrentPassword(replacement);
  }
  await expect(dashboardHeading).toBeVisible();

  const metrics = await requestJson(await page.request.get('/api/v1/metrics/history?minutes=60'));
  expect(metrics.retention_minutes).toBe(1440); // rétention de 24 h (cahier)
  expect(Array.isArray(metrics.items)).toBe(true);
  const alertsBefore = await requestJson(await page.request.get('/api/v1/alerts'));
  expect(Array.isArray(alertsBefore.items)).toBe(true);
  await page
    .locator('nav')
    .getByRole('button', { name: /Supervision/ })
    .click();
  await expect(page.getByText('Temps réel actif')).toBeVisible({ timeout: 10_000 });
  let disconnectFault;
  try {
    const csrf = await requestJson(await page.request.get('/api/v1/auth/csrf'));
    disconnectFault = await requestJson(
      await page.request.post('/api/v1/simulator/faults', {
        headers: { 'x-csrf-token': csrf.csrfToken, 'idempotency-key': crypto.randomUUID() },
        data: { kind: 'switch_disconnect', params: { switch: 's1' } },
      }),
    );
    await expect
      .poll(
        async () => {
          const current = await requestJson(await page.request.get('/api/v1/alerts'));
          return current.items.some((alert) => alert.code === 'SWITCH_DISCONNECTED');
        },
        { timeout: 25_000, intervals: [500, 1000, 2000] },
      )
      .toBe(true);
    await expect(page.getByText('Switch déconnecté')).toBeVisible({ timeout: 10_000 });
  } finally {
    if (disconnectFault) {
      const cleanupCsrf = await requestJson(await page.request.get('/api/v1/auth/csrf'));
      const removeFault = await page.request.delete(
        `/api/v1/simulator/faults/${disconnectFault.id}`,
        {
          headers: {
            'x-csrf-token': cleanupCsrf.csrfToken,
            'idempotency-key': crypto.randomUUID(),
          },
        },
      );
      expect(removeFault.status()).toBe(204);
    }
  }
  await expect
    .poll(
      async () => {
        const current = await requestJson(await page.request.get('/api/v1/alerts'));
        return current.items.some((alert) => alert.code === 'SWITCH_DISCONNECTED');
      },
      { timeout: 25_000, intervals: [500, 1000, 2000] },
    )
    .toBe(false);

  const topology = await requestJson(await page.request.get('/api/v1/topology'));
  expect(
    ['s1', 's2', 's3'].every((nom) => topology.switches.some((item) => item.nom === nom)),
  ).toBe(true);
  expect(topology.machines.length).toBeGreaterThanOrEqual(6);
  let machineIndex = 7;
  while (topology.machines.some((machine) => machine.nom === `vm${machineIndex}`))
    machineIndex += 1;
  const createdVmName = `vm${machineIndex}`;

  await page
    .locator('nav')
    .getByRole('button', { name: /Machines/ })
    .click();
  await page.getByLabel('Nom', { exact: true }).fill(createdVmName);
  await page
    .locator('#machine-creation select')
    .selectOption(topology.switches.find((item) => item.nom === 's1').id);
  await page.getByRole('button', { name: 'Créer la machine' }).click();

  let created;
  await expect
    .poll(
      async () => {
        const current = await requestJson(await page.request.get('/api/v1/topology'));
        created = current.machines.find((machine) => machine.nom === createdVmName);
        return created?.statut_sync;
      },
      { timeout: 25_000, intervals: [250, 500, 1000] },
    )
    .toBe('applique');
  expect(created?.etat).toBe('demarree');
  const before = await requestJson(
    await page.request.get(`/api/v1/connectivity/probe?src=${created.id}&dst=vm3`),
  );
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
  await expect
    .poll(
      async () => {
        const result = await requestJson(await page.request.get('/api/v1/operations'));
        appliedPolicy = result.items.find(
          (item) => item.type === 'appliquer_modele' && !priorPolicyIds.has(item.id),
        );
        return appliedPolicy?.statut;
      },
      { timeout: 30_000, intervals: [250, 500, 1000] },
    )
    .toBe('appliquee');
  const isolated = await requestJson(
    await page.request.get(`/api/v1/connectivity/probe?src=${created.id}&dst=vm3`),
  );
  expect(isolated.allowed).toBe(false);

  const beforeRestartOperations = await requestJson(await page.request.get('/api/v1/operations'));
  const beforeRestartIds = new Set(beforeRestartOperations.items.map((item) => item.id));
  const restartCsrf = await requestJson(await page.request.get('/api/v1/auth/csrf'));
  const restartFault = await requestJson(
    await page.request.post('/api/v1/simulator/faults', {
      headers: { 'x-csrf-token': restartCsrf.csrfToken, 'idempotency-key': crypto.randomUUID() },
      data: { kind: 'controller_restart', params: { keep_flows: false } },
    }),
  );
  try {
    let resyncOperation;
    await expect
      .poll(
        async () => {
          const current = await requestJson(await page.request.get('/api/v1/operations'));
          resyncOperation = current.items.find(
            (item) =>
              item.type === 'reconcilier' &&
              item.parametres?.cause === 'controller_restarted' &&
              !beforeRestartIds.has(item.id),
          );
          return resyncOperation?.statut;
        },
        { timeout: 45_000, intervals: [500, 1000, 2000] },
      )
      .toBe('appliquee');
    const afterResync = await requestJson(
      await page.request.get(`/api/v1/connectivity/probe?src=${created.id}&dst=vm3`),
    );
    expect(afterResync.allowed).toBe(false);
  } finally {
    const cleanupCsrf = await requestJson(await page.request.get('/api/v1/auth/csrf'));
    const removeRestart = await page.request.delete(`/api/v1/simulator/faults/${restartFault.id}`, {
      headers: { 'x-csrf-token': cleanupCsrf.csrfToken, 'idempotency-key': crypto.randomUUID() },
    });
    expect(removeRestart.status()).toBe(204);
  }

  await page.getByRole('button', { name: /Opérations/ }).click();
  await page
    .getByRole('row')
    .filter({ hasText: appliedPolicy.id.slice(0, 8) })
    .getByRole('button', { name: 'Annuler' })
    .click();
  await expect(page.getByRole('heading', { name: 'Annuler cette opération' })).toBeVisible();
  const cascadeBox = page.getByLabel('Je confirme l’annulation en cascade');
  if (await cascadeBox.isVisible()) await cascadeBox.check();
  await page.getByRole('button', { name: 'Confirmer l’annulation' }).click();
  let rollback;
  await expect
    .poll(
      async () => {
        const result = await requestJson(await page.request.get('/api/v1/operations'));
        rollback = result.items.find(
          (item) => item.type === 'annuler' && item.operation_parente_id === appliedPolicy.id,
        );
        return rollback?.statut;
      },
      { timeout: 30_000, intervals: [250, 500, 1000] },
    )
    .toBe('appliquee');
  const restored = await requestJson(
    await page.request.get(`/api/v1/connectivity/probe?src=${created.id}&dst=vm3`),
  );
  expect(restored.allowed).toBe(true);

  const csrf = await requestJson(await page.request.get('/api/v1/auth/csrf'));
  const fault = await requestJson(
    await page.request.post('/api/v1/simulator/faults', {
      headers: { 'x-csrf-token': csrf.csrfToken, 'idempotency-key': crypto.randomUUID() },
      data: { kind: 'fail_next', params: { target: 'putFlow', count: 1 } },
    }),
  );
  try {
    const beforeFaultOperations = await requestJson(await page.request.get('/api/v1/operations'));
    const priorFaultOperationIds = new Set(beforeFaultOperations.items.map((item) => item.id));
    await page.getByRole('button', { name: /Modèles/ }).click();
    await page.getByLabel('Machine à isoler').selectOption(created.id);
    await page.getByRole('button', { name: 'Prévisualiser' }).click();
    await page.getByRole('button', { name: 'Appliquer l’isolation' }).click();
    let compensated;
    await expect
      .poll(
        async () => {
          const result = await requestJson(await page.request.get('/api/v1/operations'));
          compensated = result.items.find(
            (item) => item.type === 'appliquer_modele' && !priorFaultOperationIds.has(item.id),
          );
          return compensated?.statut;
        },
        { timeout: 30_000, intervals: [250, 500, 1000] },
      )
      .toBe('annulee');
    const afterFailure = await requestJson(
      await page.request.get(`/api/v1/connectivity/probe?src=${created.id}&dst=vm3`),
    );
    expect(afterFailure.allowed).toBe(true);
  } finally {
    const cleanupCsrf = await requestJson(await page.request.get('/api/v1/auth/csrf'));
    const removeFault = await page.request.delete(`/api/v1/simulator/faults/${fault.id}`, {
      headers: { 'x-csrf-token': cleanupCsrf.csrfToken, 'idempotency-key': crypto.randomUUID() },
    });
    expect(removeFault.status()).toBe(204);
  }

  const crashCsrf = await requestJson(await page.request.get('/api/v1/auth/csrf'));
  const crashFault = await requestJson(
    await page.request.post('/api/v1/simulator/faults', {
      headers: { 'x-csrf-token': crashCsrf.csrfToken, 'idempotency-key': crypto.randomUUID() },
      data: { kind: 'vm_crash', params: { vm: createdVmName } },
    }),
  );
  try {
    await expect
      .poll(
        async () => {
          const current = await requestJson(await page.request.get('/api/v1/alerts'));
          return current.items.some(
            (alert) => alert.code === 'VM_CRASHED' && alert.cible_id === created.id,
          );
        },
        { timeout: 25_000, intervals: [500, 1000, 2000] },
      )
      .toBe(true);
    const previousOperations = await requestJson(await page.request.get('/api/v1/operations'));
    const previousOperationIds = new Set(previousOperations.items.map((operation) => operation.id));
    await page
      .locator('nav')
      .getByRole('button', { name: /Supervision/ })
      .click();
    await page.getByRole('button', { name: 'Comparer maintenant' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Comparaison terminée' })).toBeVisible({
      timeout: 15_000,
    });
    const report = await requestJson(await page.request.get('/api/v1/reconciliation'));
    expect(report.rapport.total).toBeGreaterThan(0);
    expect(
      report.rapport.ecarts.some((item) => item.type === 'machine' && item.cible_id === created.id),
    ).toBe(true);
    await page.getByRole('button', { name: 'Corriger tous les écarts' }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Correction mise en file' }),
    ).toBeVisible();
    let reconciliationOperation;
    await expect
      .poll(
        async () => {
          const current = await requestJson(await page.request.get('/api/v1/operations'));
          reconciliationOperation = current.items.find(
            (item) => item.type === 'reconcilier' && !previousOperationIds.has(item.id),
          );
          return reconciliationOperation?.statut;
        },
        { timeout: 45_000, intervals: [500, 1000, 2000] },
      )
      .toBe('appliquee');
    await expect
      .poll(
        async () => {
          const current = await requestJson(await page.request.get('/api/v1/reconciliation'));
          return current.rapport?.total;
        },
        { timeout: 15_000, intervals: [500, 1000] },
      )
      .toBe(0);
    await expect
      .poll(
        async () => {
          const current = await requestJson(await page.request.get('/api/v1/alerts'));
          return current.items.some((alert) => alert.code === 'DRIFT_DETECTED');
        },
        { timeout: 10_000, intervals: [500, 1000] },
      )
      .toBe(false);
    await expect
      .poll(
        async () => {
          const current = await requestJson(await page.request.get('/api/v1/alerts'));
          return current.items.some(
            (alert) => alert.code === 'VM_CRASHED' && alert.cible_id === created.id,
          );
        },
        { timeout: 25_000, intervals: [500, 1000, 2000] },
      )
      .toBe(false);
  } finally {
    const cleanupCsrf = await requestJson(await page.request.get('/api/v1/auth/csrf'));
    const removeCrash = await page.request.delete(`/api/v1/simulator/faults/${crashFault.id}`, {
      headers: { 'x-csrf-token': cleanupCsrf.csrfToken, 'idempotency-key': crypto.randomUUID() },
    });
    expect(removeCrash.status()).toBe(204);
  }

  await page
    .locator('nav')
    .getByRole('button', { name: /Journal/ })
    .click();
  await page.getByRole('button', { name: 'Vérifier la chaîne' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Chaîne valide' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('isolation-audit.png'), fullPage: true });
});
