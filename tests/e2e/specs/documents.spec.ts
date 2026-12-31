import { test, expect } from './fixtures';
import { gotoAuthed } from './helpers';

// A 1x1 PNG (valid magic bytes so the server's file-type check accepts it).
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

test.describe('Filing documents', () => {
  test('upload a document to a filing, see it listed, then take it away', async ({ page }) => {
    // Open a filing's detail page via the shipments list.
    await gotoAuthed(page, '/shipments');
    await page.locator('table tbody tr a[href^="/shipments/"]').first().click();
    await expect(page).toHaveURL(/\/shipments\/[^/]+$/);

    const fileName = `e2e-upload-${Date.now()}.png`;

    const documents = page.getByRole('region', { name: 'Documents' });
    await documents.getByRole('button', { name: 'Add documents' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Files', { exact: true }).setInputFiles({ name: fileName, mimeType: 'image/png', buffer: PNG_1x1 });
    await dialog.getByLabel(fileName).selectOption('other');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(documents.getByText(fileName)).toBeVisible({ timeout: 15000 });

    // Clean up. On a filing that was sent it can only be marked as replaced.
    const remove = documents.getByRole('button', { name: `Remove ${fileName}` });
    if (await remove.isVisible()) {
      await remove.click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
      await expect(documents.getByText(fileName)).toHaveCount(0, { timeout: 15000 });
    } else {
      await documents.getByRole('button', { name: `Mark ${fileName} as replaced` }).click();
      await dialog.getByRole('textbox').fill('Added by a test');
      await dialog.getByRole('button', { name: 'Mark as replaced' }).click();
      await expect(documents.getByText('Added by a test')).toHaveCount(1, { timeout: 15000 });
    }
  });
});
