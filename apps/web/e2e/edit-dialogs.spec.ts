import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'correct horse battery staple';
const SHOTS = 'e2e/screenshots';

async function shot(page: Page, name: string) {
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false, animations: 'disabled' });
}

async function register(page: Page) {
  await page.goto('/register');
  await page
    .getByLabel('Email')
    .fill(`e2e.${Date.now()}.${Math.floor(Math.random() * 1e6)}@example.com`);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Library', exact: true })).toBeVisible();
}

test('a new account starts with credits', async ({ page }) => {
  await register(page);
  const credits = Number((await page.getByTestId('credits-balance').innerText()).replace(/,/g, ''));
  expect(credits).toBeGreaterThan(0);
});

test('folders, labels, rename and delete use proper dialogs, not browser pop-ups', async ({
  page,
}) => {
  // Any native alert, prompt or confirm fails the test.
  page.on('dialog', (d) => {
    throw new Error(`Unexpected browser ${d.type()}: ${d.message()}`);
  });
  await register(page);

  // New folder: Escape closes; an empty name is refused inside the dialog.
  await page.getByRole('button', { name: '+ New folder' }).click();
  const folderDialog = page.getByRole('dialog', { name: 'New folder' });
  await expect(folderDialog).toBeVisible();
  await expect(folderDialog.getByLabel('Folder name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(folderDialog).toBeHidden();
  await page.getByRole('button', { name: '+ New folder' }).click();
  await folderDialog.getByRole('button', { name: 'Create folder' }).click();
  await expect(folderDialog.getByRole('alert')).toContainText('Enter folder name');
  await folderDialog.getByLabel('Folder name').fill('Tax 2026');
  await shot(page, 'dialog-new-folder');
  await folderDialog.getByRole('button', { name: 'Create folder' }).click();
  await expect(folderDialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Tax 2026' })).toBeVisible();

  // New label with a colour.
  await page.getByRole('button', { name: '+ New label' }).click();
  const labelDialog = page.getByRole('dialog', { name: 'New label' });
  await labelDialog.getByLabel('Label name').fill('Contracts');
  await labelDialog.getByLabel('Green').check({ force: true });
  await shot(page, 'dialog-new-label');
  await labelDialog.getByRole('button', { name: 'Create label' }).click();
  await expect(labelDialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Contracts' })).toBeVisible();

  // Upload, then rename and delete through dialogs.
  await page.getByLabel('Choose files to upload').setInputFiles({
    name: 'memo.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('A short memo about the office move.\n'),
  });
  const row = page.getByTestId('document-row').filter({ hasText: 'memo' });
  await expect(row.getByTestId('document-status')).toHaveText('Ready', { timeout: 30_000 });
  await row.getByRole('button', { name: 'Rename' }).click();
  const renameDialog = page.getByRole('dialog', { name: 'Rename document' });
  await expect(renameDialog.getByLabel('Name')).toHaveValue('memo');
  await renameDialog.getByLabel('Name').fill('Office move memo');
  await renameDialog.getByRole('button', { name: 'Save name' }).click();
  const renamed = page.getByTestId('document-row').filter({ hasText: 'Office move memo' });
  await expect(renamed).toBeVisible();

  await renamed.getByRole('button', { name: 'Delete' }).click();
  const deleteDialog = page.getByRole('dialog', { name: 'Delete this document?' });
  await expect(deleteDialog).toContainText('Office move memo');
  await shot(page, 'dialog-delete');
  await deleteDialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(renamed).toBeVisible();
  await renamed.getByRole('button', { name: 'Delete' }).click();
  await deleteDialog.getByRole('button', { name: 'Delete document' }).click();
  await expect(renamed).toBeHidden();
});

test('edit a document by hand: review the redline, save a new version', async ({ page }) => {
  page.on('dialog', (d) => {
    throw new Error(`Unexpected browser ${d.type()}: ${d.message()}`);
  });
  await register(page);
  await page.getByLabel('Choose files to upload').setInputFiles({
    name: 'policy.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(
      '# Leave policy\n\nStaff get 25 days of annual leave.\n\nRequests go to your manager.\n',
    ),
  });
  const row = page.getByTestId('document-row').filter({ hasText: 'policy' });
  await expect(row.getByTestId('document-status')).toHaveText('Ready', { timeout: 30_000 });
  await row.getByRole('link', { name: 'policy' }).click();
  await expect(page.getByTestId('document-text')).toContainText('25 days');

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByLabel('Document text');
  await expect(editor).toBeFocused();
  await expect(page.getByRole('button', { name: 'Review and save' })).toBeDisabled();
  await editor.fill(
    '# Leave policy\n\nStaff get 28 days of annual leave.\n\nRequests go to your manager and HR.\n',
  );

  await page.getByRole('tab', { name: 'Preview' }).click();
  await expect(page.getByTestId('document-editor')).toContainText('28 days');
  await shot(page, 'editor-preview');

  await page.getByRole('button', { name: 'Review and save' }).click();
  const review = page.getByRole('dialog', { name: 'Review your changes' });
  await expect(review.locator('del')).toContainText(['25']);
  await expect(review.locator('ins').first()).toContainText('28');
  await shot(page, 'editor-review');
  await review.getByRole('button', { name: 'Save version 2' }).click();
  await expect(review).toBeHidden();
  await expect(page.getByText('Saved as version 2.')).toBeVisible();
  await expect(page.getByTestId('document-text')).toContainText('28 days');
  await expect(page.getByTestId('document-text')).toContainText('manager and HR');

  await page.getByRole('button', { name: 'Versions' }).click();
  await expect(page.getByTestId('version-row').first()).toContainText('Edited by you');

  // Cancel with unsaved changes asks first, in a dialog.
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Document text').fill('Something else entirely.');
  await page.getByRole('button', { name: 'Cancel' }).click();
  const discard = page.getByRole('dialog', { name: 'Discard your changes?' });
  await discard.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.getByTestId('document-text')).toContainText('28 days');
});

test('chat page: folder option only with folders, empty folders cannot start a chat, chats delete from the list', async ({
  page,
}) => {
  page.on('dialog', (d) => {
    throw new Error(`Unexpected browser ${d.type()}: ${d.message()}`);
  });
  await register(page);
  await page.getByLabel('Choose files to upload').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('The launch is on 3 March.\n'),
  });
  const row = page.getByTestId('document-row').filter({ hasText: 'notes' });
  await expect(row.getByTestId('document-status')).toHaveText('Ready', { timeout: 30_000 });

  // No folders yet: no folder option.
  await page.getByRole('link', { name: 'Chat', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'A whole folder' })).toHaveCount(0);

  // An empty folder can be picked but cannot start a chat.
  await page.getByRole('button', { name: '+ New folder' }).click();
  const d = page.getByRole('dialog', { name: 'New folder' });
  await d.getByLabel('Folder name').fill('Empty');
  await d.getByRole('button', { name: 'Create folder' }).click();
  await page.goto('/chat');
  await page.getByRole('radio', { name: 'A whole folder' }).click();
  await page.getByLabel('Folder (with its subfolders)').selectOption({ label: 'Empty (empty)' });
  await expect(page.getByTestId('folder-empty')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start chat' })).toBeDisabled();

  // A chat on the document, then delete it from the list.
  await page.getByRole('radio', { name: 'Pick documents' }).click();
  await page.getByRole('checkbox', { name: 'notes' }).check();
  await page.getByRole('button', { name: 'Start chat' }).click();
  await page.getByLabel('Your question').fill('When is the launch?');
  await page.keyboard.press('Enter');
  await expect(
    page.getByTestId('assistant-message').getByTestId('citation-chip').first(),
  ).toBeVisible({
    timeout: 20_000,
  });
  await page.goto('/chat');
  const chat = page.getByTestId('chat-row').first();
  await expect(chat).toContainText('Launch');
  await chat.getByRole('button', { name: /^Delete chat/ }).click();
  await page
    .getByRole('dialog', { name: 'Delete this chat?' })
    .getByRole('button', { name: 'Delete chat' })
    .click();
  await expect(page.getByTestId('chat-row')).toHaveCount(0);
});
