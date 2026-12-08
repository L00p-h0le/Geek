import { defineConfig } from '@playwright/test';
import { env } from 'node:process';

export default defineConfig({
  testDir: './tests/browser',
  outputDir: 'node_modules/.cache/g33k-playwright',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    launchOptions: env.G33K_CHROMIUM ? { executablePath: env.G33K_CHROMIUM } : undefined,
  },
  webServer: {
    command: 'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
  },
});
