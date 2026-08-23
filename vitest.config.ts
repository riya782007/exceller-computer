import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      // `server-only` throws unless the bundler sets the `react-server`
      // condition, which Vitest does not. See the stub for why this is safe.
      'server-only': path.resolve(__dirname, './tests/stubs/server-only.ts'),
    },
  },
})
