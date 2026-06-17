# Assets

The game ships **fully playable with procedural placeholder geometry** — no
external assets are required or bundled. This keeps the project 100% free with
no licensing concerns.

When you want nicer visuals/audio, drop **free CC0 / MIT** assets here and wire
them in. Suggested sources (all free):

| Folder        | What goes here                          | Free sources |
|---------------|-----------------------------------------|--------------|
| `models/`     | `.glb` / `.gltf` animal + vehicle models | [Quaternius](https://quaternius.com/) (animals, vehicles), [Kenney](https://kenney.nl/assets) (nature kit) |
| `audio/`      | `.ogg` / `.mp3` engine, chime, beeps     | [Kenney audio](https://kenney.nl/assets?q=audio), freesound.org (filter CC0) |
| `textures/`   | ground / sky textures                    | [ambientCG](https://ambientcg.com/) (CC0) |

## How to swap in a model

1. Put e.g. `fox.glb` in `assets/models/`.
2. In `src/player.js`, replace the body of `buildAvatar()` with a `GLTFLoader`
   load and return the loaded scene as a `THREE.Group` (keep the same return
   shape so the rest of the game keeps working):

   ```js
   import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
   const loader = new GLTFLoader();
   const gltf = await loader.loadAsync(
     new URL('../assets/models/fox.glb', import.meta.url).href
   );
   const group = gltf.scene;
   ```
3. Do the same in `src/vehicle.js` `buildVehicleMesh()` for two-wheelers.
4. For audio, load files in `src/audio.js` instead of synthesizing tones.

**Only add assets you have the rights to** (CC0 or compatible). Do not commit
anything you can't redistribute.
