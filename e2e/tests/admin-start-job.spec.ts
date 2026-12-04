import { APIRequestContext, Browser, expect, test } from '@playwright/test';
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { E2E_ENV } from '../playwright.config';

async function loginLink(request: APIRequestContext, email: string) {
  for (let i = 0; i < 40; i++) {
    const search = await (await request.get(`http://localhost:8025/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).json();
    if (search.messages?.length) {
      const message = await (await request.get(`http://localhost:8025/api/v1/message/${search.messages[0].ID}`)).json();
      return /(http\S+token=[\w-]+)/.exec(message.Text)![1];
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no login email for ${email}`);
}

const cli = (cmd: string) => execSync(`pnpm --filter @summarize/api ${cmd}`, { env: { ...process.env, ...E2E_ENV }, stdio: 'inherit' });

async function login(browser: Browser, request: APIRequestContext, email: string) {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send login link' }).click();
  await expect(page.getByText('Check your inbox')).toBeVisible();
  await page.goto(await loginLink(request, email));
  await expect(page.getByTestId('balance')).toBeVisible(); // verified: the session cookie is set
  return page;
}

test('admin uploads a PDF for a user and starts a free summary; the user sees it, balance unchanged', async ({ browser, request }) => {
  const stamp = Date.now();
  const adminEmail = `e2e-admin-${stamp}@example.com`;
  const userEmail = `e2e-user-${stamp}@example.com`;
  cli(`grant ${adminEmail} 1`); // creates the account; the role CLI needs an existing user
  cli(`role ${adminEmail} admin`);
  cli(`grant ${userEmail} 10`);

  const admin = await login(browser, request, adminEmail);
  await admin.goto(`/admin/users?q=${encodeURIComponent(userEmail)}`);
  await admin.getByRole('link', { name: userEmail }).click();
  await expect(admin.getByTestId('admin-balance')).toHaveText('10');

  await admin.getByTestId('admin-start-upload').setInputFiles(resolve(__dirname, '../fixtures/sample.pdf'));
  await expect(admin.getByTestId('admin-start-go')).toBeVisible({ timeout: 60_000 });
  await expect(admin.getByTestId('admin-start-free')).toBeChecked();
  admin.once('dialog', (d) => d.accept());
  await admin.getByTestId('admin-start-go').click();
  await admin.getByTestId('admin-start-job-link').click();
  await expect(admin.getByText('Started by admin')).toBeVisible();
  await expect(admin.getByText('Free (admin grant)')).toBeVisible();
  // the admin job page does not poll: completion is checked on the user's page, then reloaded here

  const user = await login(browser, request, userEmail);
  await expect(user.getByTestId('balance')).toHaveText('10 credits');
  await user.goto('/jobs');
  await expect(user.getByText('Started by support')).toBeVisible();
  await user.getByRole('link', { name: 'sample.pdf' }).click();
  await expect(user.getByText('Started by support')).toBeVisible();
  await expect(user.getByRole('button', { name: 'Download .md' })).toBeVisible({ timeout: 60_000 });
  await expect(user.getByTestId('balance')).toHaveText('10 credits');
  await admin.reload();
  await expect(admin.getByText(/done · /)).toBeVisible();
});
