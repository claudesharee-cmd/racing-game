import { defineConfig } from 'vite';

// IMPORTANT: For GitHub *Project* Pages the site is served from
//   https://<user>.github.io/<REPO_NAME>/
// so Vite must emit asset URLs prefixed with that repo name. If you fork or
// rename the repo, change REPO_NAME below (or set the BASE env var) to match.
// For a *User/Org* page (repo named <user>.github.io) set REPO_NAME = ''.
const REPO_NAME = process.env.BASE ?? '/racing-game/';

export default defineConfig({
  base: REPO_NAME,
  server: {
    host: true, // expose on the LAN so you can test from a phone during dev
  },
  build: {
    target: 'es2020',
    sourcemap: false,
  },
});
