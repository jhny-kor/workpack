import { defineConfig } from 'vitest/config';
import { testParallelism } from './scripts/test-runtime.js';
export default defineConfig({test:{include:['tests/**/*.test.ts'],testTimeout:30000,...testParallelism()}});
