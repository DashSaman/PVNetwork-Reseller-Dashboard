// Follow the same navigation path a keyboard or touch user takes on each viewport.
export async function selectSection(page, name, timeout = 30000) {
  await page.locator('.pv-workspace').waitFor({ timeout });
  const trigger = page.locator('.pv-trigger');
  const compact = await trigger.isVisible();
  if (compact) await trigger.click({ timeout });
  const navigation = page.locator(compact ? '.pv-drawer nav' : '.pv-rail nav');
  await navigation.getByRole('button', { name, exact: true }).click({ timeout });
  if (compact) await page.locator('.pv-drawer').waitFor({ state: 'hidden', timeout });
  await page.locator('.pv-toolbar').getByRole('heading', { name, exact: true }).waitFor({ timeout });
}
