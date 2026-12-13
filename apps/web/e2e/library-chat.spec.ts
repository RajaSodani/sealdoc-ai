import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'correct horse battery staple';
const SHOTS = 'e2e/screenshots';

const LEASE = [
  '# Lease agreement',
  '',
  'The tenant is Alex Morgan and the landlord is Sam Patel.',
  '',
  ...Array.from(
    { length: 30 },
    (_, i) =>
      `Clause ${i + 1}: the property is let furnished and kept in good repair by the landlord.`,
  ),
  '',
  '## Deposit',
  '',
  'The deposit is 1,200 pounds, returned within 30 days of the end of the tenancy.',
  '',
].join('\n');

async function shot(page: Page, name: string) {
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true, animations: 'disabled' });
}

async function register(page: Page) {
  const email = `e2e.${Date.now()}.${Math.floor(Math.random() * 1e6)}@example.com`;
  await page.goto('/register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Library', exact: true })).toBeVisible();
  return email;
}

test('upload a file, see it reach Ready, ask about it and open a cited page', async ({ page }) => {
  const cspErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /Content Security Policy/i.test(msg.text()))
      cspErrors.push(msg.text());
  });
  await register(page);

  await page.getByLabel('Choose files to upload').setInputFiles({
    name: 'lease.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(LEASE),
  });
  await expect(page.getByTestId('document-status').first()).toHaveText('Ready', {
    timeout: 30_000,
  });
  const row = page.getByTestId('document-row').filter({ hasText: 'lease' });
  await expect(row.getByTestId('document-status')).toHaveText('Ready');
  await shot(page, 'library-uploaded');

  // Open the document and ask in the side panel.
  await row.getByRole('link', { name: 'lease' }).click();
  await expect(page.getByTestId('document-text')).toContainText('1,200 pounds');
  await page.getByRole('button', { name: 'Start a chat' }).click();
  await page.getByLabel('Your question').fill('How much is the deposit?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  const answer = page.getByTestId('assistant-message').last();
  await expect(answer.getByTestId('citation-chip').first()).toBeVisible({ timeout: 20_000 });
  await shot(page, 'document-chat');

  // Credits went down after the answer.
  const credits = Number((await page.getByTestId('credits-balance').innerText()).replace(/,/g, ''));
  expect(credits).toBeLessThan(1000);

  // Beside its document, a citation scrolls there and flashes the cited lines, then fades.
  await answer.getByTestId('citation-chip').first().click();
  const cited = page.getByTestId('document-text').locator('[data-cited]');
  await expect(cited.first()).toContainText('1,200 pounds');
  await expect(cited).toHaveCount(0, { timeout: 6_000 });

  // Selecting text attaches it to the chat box; the question is then about that passage.
  const para = page.getByTestId('document-text').locator('p', { hasText: '1,200 pounds' });
  const box = await para.boundingBox();
  if (!box) throw new Error('paragraph not on screen');
  await page.mouse.move(box.x + 2, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 10, box.y + box.height - 6, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('form').getByTestId('quote-card')).toContainText('1,200 pounds');
  await page.getByLabel('Your question').fill('Is this refundable?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByTestId('user-message').last().getByTestId('quote-card')).toContainText(
    '1,200 pounds',
  );
  await expect(page.locator('form').getByTestId('quote-card')).toHaveCount(0);
  expect(cspErrors).toEqual([]);
});

test('chat page: pick a document, ask, regenerate', async ({ page }) => {
  await register(page);
  await page.getByLabel('Choose files to upload').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Project Falcon launches on 3 March. The budget is 40,000 pounds.\n'),
  });
  await expect(page.getByTestId('document-status').first()).toHaveText('Ready', {
    timeout: 30_000,
  });

  await page.getByRole('link', { name: 'Chat', exact: true }).click();
  await page.getByRole('checkbox', { name: 'notes' }).check();
  await page.getByRole('button', { name: 'Start chat' }).click();
  await expect(page).toHaveURL(/\/chat\/[0-9a-f]{24}$/);
  await page.getByLabel('Your question').fill('When does Project Falcon launch?');
  await page.keyboard.press('Enter');
  await expect(
    page.getByTestId('assistant-message').getByTestId('citation-chip').first(),
  ).toBeVisible({ timeout: 20_000 });

  // Away from the document, a citation opens the passage, then the document there.
  await page.getByTestId('assistant-message').getByTestId('citation-chip').first().click();
  const source = page.getByRole('dialog', { name: /^Source 1/ });
  await expect(source.getByTestId('citation-passage')).toContainText('Project Falcon');
  await source.getByRole('button', { name: 'Show in document' }).click();
  await expect(page).toHaveURL(/\/documents\/[0-9a-f]{24}(#page-\d+)?$/);
  await expect(page.getByTestId('document-text').locator('[data-cited]').first()).toContainText(
    'Project Falcon',
  );
  await page.goBack();

  // No model choice anywhere: the admin decides which model answers.
  await expect(page.getByRole('combobox', { name: /model/i })).toHaveCount(0);
  await page.getByTestId('assistant-message').getByRole('button', { name: 'Regenerate' }).click();
  await expect(page.getByTestId('assistant-message')).toContainText('2 / 2', { timeout: 20_000 });
  await shot(page, 'chat-page');
});

test('an edit proposal shows as a redline; accepting it makes version 2', async ({ page }) => {
  await register(page);
  await page.getByLabel('Choose files to upload').setInputFiles({
    name: 'policy.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Staff may work from home two days a week.\n'),
  });
  await expect(page.getByTestId('document-status').first()).toHaveText('Ready', {
    timeout: 30_000,
  });
  await page.getByTestId('document-row').getByRole('link', { name: 'policy' }).click();
  await page.getByRole('button', { name: 'Start a chat' }).click();
  await page.getByLabel('Your question').fill('Please change "two days" to "three days"');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();

  const card = page.getByTestId('redline-card');
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card.locator('del')).toHaveText('two ');
  await expect(card.locator('ins')).toHaveText('three ');
  await shot(page, 'redline');
  await card.getByRole('button', { name: 'Accept' }).click();
  await expect(card).toContainText('Accepted');

  // The document beside the chat shows the new version at once, without a reload.
  await expect(page.getByTestId('document-text')).toContainText('three days a week');
  await expect(page.getByText(/· version 2$/)).toBeVisible();
  await page.getByRole('button', { name: 'Versions' }).click();
  await expect(page.getByTestId('version-row')).toHaveCount(2);
  await shot(page, 'versions');
});
