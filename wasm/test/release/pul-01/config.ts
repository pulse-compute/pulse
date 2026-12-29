import { defineConfig } from '@pulse-compute/pulse'
export default defineConfig(scope => ({
  pulse: { entry: 'app.ts', defaultProfile: 'native', strict: true },
  js: { host: 'node', target: 'javascript', outDir: 'js', schemas: { maxBytes: 2097152 } },
  native: { host: 'node', target: 'native', outDir: 'native', schemas: { maxBytes: 2097152 } },
}))
