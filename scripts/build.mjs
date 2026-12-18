import { build } from 'esbuild'

await build({
  entryPoints: ['src/client.ts'],
  outfile: 'client.js',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome120',
  logLevel: 'info',
})
