import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths, so the build works at a domain root and under a sub-path such as GitHub Pages.
  base: './',
  // The demo imports kiln's own parser and diff from ../src.
  server: { fs: { allow: ['..'] } },
});
