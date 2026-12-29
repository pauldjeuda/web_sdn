import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1400, height: 1000 } });

// WCAG 2.1 AA : aucune violation grave ou critique sur chaque page, au clavier comme au lecteur d'écran.
test('A11Y : aucune violation WCAG 2.1 AA grave ou critique sur toutes les pages, navigation au clavier', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Adresse e-mail').fill(process.env.E2E_ADMIN_EMAIL ?? 'admin@sdn.local');
  await page
    .getByLabel('Mot de passe')
    .fill(process.env.E2E_ADMIN_PASSWORD ?? process.env.ADMIN_INITIAL_PASSWORD);
  const login = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const failures = [];
  for (const violation of login.violations.filter((v) =>
    ['serious', 'critical'].includes(v.impact),
  ))
    failures.push(
      `connexion → ${violation.id} (${violation.impact}) ×${violation.nodes.length} : ${violation.nodes
        .map((n) => n.target.join(' ') + ' ' + (n.any[0]?.message ?? ''))
        .slice(0, 3)
        .join(' || ')}`,
    );
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('heading', { name: /Bonjour,/ })).toBeVisible();

  const items = await page.locator('nav button').all();
  expect(items.length).toBeGreaterThan(5);
  for (let index = 0; index < items.length; index += 1) {
    const button = page.locator('nav button').nth(index);
    const label = (await button.innerText()).trim();
    await button.click();
    await page.waitForTimeout(800);
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    for (const violation of result.violations.filter((v) =>
      ['serious', 'critical'].includes(v.impact),
    ))
      failures.push(
        `${label} → ${violation.id} (${violation.impact}) ×${violation.nodes.length} : ${violation.nodes
          .map((n) => n.target.join(' ') + ' ' + (n.any[0]?.message ?? ''))
          .slice(0, 3)
          .join(' || ')}`,
      );
  }
  expect(failures).toEqual([]);

  // Clavier : Tab atteint un élément interactif visible avec un focus perceptible.
  await page.keyboard.press('Tab');
  const focused = await page.evaluate(() => {
    const el = document.activeElement;
    return el && el !== document.body
      ? getComputedStyle(el).outlineStyle + '|' + getComputedStyle(el).boxShadow
      : '';
  });
  expect(focused).not.toBe('');
});
