import { defineConfig } from 'vitest/config';

// Tests that need a real Postgres: transactions, row locks and triggers,
// which a mocked Prisma client cannot prove. The global setup creates a
// throwaway database, applies every migration and drops it afterwards.
// Run: npm run test:db   (TEST_DATABASE_URL picks the server; localhost only)
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/__dbtests__/**/*.dbtest.ts'],
    globalSetup: ['./src/__dbtests__/globalSetup.ts'],
    setupFiles: ['./src/test-setup.ts'],
    // One shared database: files run one after another.
    fileParallelism: false,
  },
});
