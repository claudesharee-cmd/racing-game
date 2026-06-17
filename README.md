# 🐾🏁 Hidden Wheels

A **free, 100% static, browser multiplayer 3D find-and-race game.** No backend,
no installs, no API keys. One player hosts and shares a 5-letter code; up to 4
others on the same WiFi join by code. Everyone spawns as a low-poly animal,
hunts for hidden two-wheelers scattered across a stylized wildlife world, mounts
one, and races to the finish.

Multiplayer is pure **browser-to-browser WebRTC** via
[Trystero](https://github.com/dmotz/trystero) — there is no server to run. The
whole game is static files served over HTTPS from GitHub Pages.

---

## Play (no setup)

Open the deployed link, enter a name, pick an animal, then:

- **Host** → you get a room code. Share it.
- **Join** → type the code.

Works best when everyone is on the **same WiFi** (direct P2P over the LAN). It
may also connect across networks but that isn't guaranteed.

> WebRTC requires a secure context (HTTPS). The GitHub Pages link is HTTPS, so
> it just works. Plain `http://` (other than `localhost`) will not.

## Controls

**On foot**
- Move forward / back: `W` `S` or `↑` `↓`
- Turn left / right: `A` `D` or `← →` (the camera auto-trails behind you)
- Look around: drag the mouse, or `Q` / `E` (re-centers when you let go)
- Mount a nearby vehicle: `M`

**Driving**
- Accelerate: `W` / `↑` · Brake / reverse: `S` / `↓`
- Steer: `A` `D` / `← →` · Handbrake: `Space`
- Dismount: `M` or `F`

Mute toggle is the 🔊 button (top-right). All sound is synthesized — no audio
files are bundled.

## Game flow

`Menu → Lobby (share code) → Search (find a ride) → 3-2-1 Countdown → Race → Results → Play again`

- The **host is authoritative** for shared state: hidden-vehicle layout, who
  claimed which vehicle (first-come wins), the race phase, and final standings.
- Each client simulates **only its own** avatar/vehicle and broadcasts its
  transform ~18 Hz; remote players are **interpolated** for smoothness.
- If the host leaves, authority **migrates** deterministically to the remaining
  peer with the lowest id (no extra messaging — everyone runs the same election).

## Run locally (dev)

```bash
npm install
npm run dev
```

Vite prints a local URL **and a LAN URL** (because `server.host` is on), so you
can test from a phone on the same WiFi during development. To test multiplayer
on one machine, open the URL in **two browser tabs/windows** — one Hosts, one
Joins with the code.

```bash
npm run build     # outputs static files to dist/
npm run preview   # serve the production build locally
```

## Deploy to GitHub Pages

1. Create a GitHub repo and push this project to `main`.
2. **Edit `vite.config.js`**: set `REPO_NAME` to `'/<your-repo-name>/'` (it
   defaults to `'/racing-game/'`). For a user/org page repo
   (`<user>.github.io`), set it to `''`.
3. In the repo: **Settings → Pages → Build and deployment → Source:
   "GitHub Actions"**.
4. Push to `main`. The workflow in `.github/workflows/deploy.yml` builds with
   Vite and publishes to Pages. Your link appears at
   `https://<user>.github.io/<repo>/`.

## Tech

- **Vite** (vanilla JS, ES modules) — dev + static build
- **Three.js** — 3D rendering (procedural low-poly art, instanced foliage,
  shadow maps, gradient sky, fog, particles)
- **Trystero** — serverless WebRTC P2P (default signaling: **Nostr**; switch
  strategy with a one-line import change in [`src/net.js`](src/net.js))
- No paid services, no licensed assets. Swap in free CC0 models/audio anytime —
  see [`assets/README.md`](assets/README.md).

## Project structure

```
index.html              # canvas + UI mount points
vite.config.js          # base path for GitHub Project Pages
src/
  main.js               # app phase machine + glue
  scene.js              # renderer, lights, sky, fog, render loop
  world.js              # ground, instanced foliage, START/FINISH zones
  player.js             # procedural animal avatar + on-foot controller
  vehicle.js            # hidden two-wheelers + arcade driving model
  camera.js             # smooth third-person chase camera
  controls.js           # keyboard/mouse input
  net.js                # Trystero P2P (roster, claims, race state, migration)
  minimap.js            # corner radar with vehicle pings
  effects.js            # dust trails + "found!" sparkles
  audio.js              # Web Audio synthesized SFX (engine, chime, countdown)
  config.js             # all tunables + animal palette
  ui/                   # menu, lobby, hud, results + styles.css
assets/                 # models/ audio/ textures/ (+ how to swap in CC0 assets)
.github/workflows/      # deploy.yml — Pages deploy on push to main
```

## License

MIT. Procedural assets only; bring your own CC0 models/audio if desired.
