import { defineConfig } from 'vite';

// base:'./' — Stake serves the build same-origin from a subpath; all asset paths
// must be relative. assetsInlineLimit:0 so runtime-loaded assets (textures, audio,
// books) are copied verbatim to dist/ and never fingerprinted out of public/assets.
export default defineConfig({
  base: './',
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
  build: {
    target: 'es2020',
    assetsInlineLimit: 0,
  },
});
