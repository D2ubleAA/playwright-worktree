import { defineConfig } from '@playwright/test';
import { withWorktree } from 'playwright-worktree';

export default withWorktree(
  defineConfig({
    testDir: '.',
    testMatch: '**/checkout.spec.ts',
    reporter: [['list'], ['html', { open: 'never' }]],
    projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  }),
);
