import { APIRequestContext, expect, test } from '@playwright/test';
import { execSync } from 'node:child_process';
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

const cli = (args: string) => execSync(`pnpm --filter @summarize/api ${args}`, { env: { ...process.env, ...E2E_ENV }, stdio: 'inherit' });

test('admin signs in as a user, is refused account deletion, returns, and sees the audit log', async ({ page, request }) => {
  const stamp = Date.now();
  const adminEmail = `e2e-admin-${stamp}@example.com`;
  const userEmail = `e2e-user-${stamp}@example.com`;
  cli(`grant ${userEmail} 42`);
  cli(`grant ${adminEmail} 5`);
  cli(`role ${adminEmail} admin`);

  await page.goto('/login');
  await page.getByLabel('Email').fill(adminEmail);
  await page.getByRole('button', { name: 'Send login link' }).click();
  await page.goto(await loginLink(request, adminEmail));
  await expect(page.getByTestId('balance')).toHaveText('5 credits');

  await page.goto(`/admin/users?q=${encodeURIComponent(userEmail)}`);
  await page.getByRole('link', { name: userEmail }).click();
  await expect(page).toHaveURL(/\/admin\/users\/[0-9a-f-]+$/);
  const userPage = new URL(page.url()).pathname;

  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Sign in as this user' }).click();
  await expect(page).toHaveURL(/\/$/);
  const banner = page.getByRole('alert');
  await expect(banner).toContainText(`You are signed in as ${userEmail}.`);
  await expect(page.getByTestId('balance')).toHaveText('42 credits');

  await page.goto('/settings');
  await expect(banner).toBeVisible();
  await page.getByLabel('Type your email address to confirm').fill(userEmail);
  await page.getByRole('button', { name: 'Delete my account' }).click();
  await expect(page.getByText('Not available while signed in as this user')).toBeVisible();

  await page.getByRole('button', { name: 'Return to your account' }).click();
  await expect(page).toHaveURL(new RegExp(`${userPage}$`));
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('balance')).toHaveText('5 credits');
  await expect(page.getByRole('heading', { name: userEmail })).toBeVisible();

  await page.getByRole('link', { name: 'Support access history' }).click();
  await expect(page.getByTestId('audit-row')).toHaveCount(3);
  const rows = page.getByTestId('audit-row');
  await expect(rows.nth(0)).toContainText('Ended');
  await expect(rows.nth(0)).toContainText('returned');
  await expect(rows.nth(1)).toContainText('Refused');
  await expect(rows.nth(1)).toContainText('/api/me');
  await expect(rows.nth(2)).toContainText('Signed in as user');
});

test('a support session ended elsewhere sends the admin back to the admin console', async ({ page, request }) => {
  const stamp = Date.now();
  const adminEmail = `e2e-admin2-${stamp}@example.com`;
  const userEmail = `e2e-user2-${stamp}@example.com`;
  cli(`grant ${userEmail} 3`);
  cli(`grant ${adminEmail} 1`);
  cli(`role ${adminEmail} admin`);
  await page.goto('/login');
  await page.getByLabel('Email').fill(adminEmail);
  await page.getByRole('button', { name: 'Send login link' }).click();
  await page.goto(await loginLink(request, adminEmail));
  await expect(page.getByTestId('balance')).toHaveText('1 credits');
  await page.goto(`/admin/users?q=${encodeURIComponent(userEmail)}`);
  await page.getByRole('link', { name: userEmail }).click();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Sign in as this user' }).click();
  await expect(page.getByRole('alert')).toContainText(userEmail);

  // End it server-side from another client (as if from a second tab), leaving this browser's imp cookie stale.
  const cookies = await page.context().cookies();
  const header = cookies.filter((c) => c.name === 'sid' || c.name === 'imp').map((c) => `${c.name}=${c.value}`).join('; ');
  const stop = await request.post('/api/auth/impersonation/stop', { headers: { Cookie: header, Origin: E2E_ENV.WEB_ORIGIN } });
  expect(stop.status()).toBe(204);

  await page.reload();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('balance')).toHaveText('1 credits');
});
