import * as THREE from 'three';
import { CONFIG } from './config.js';

// scene.js owns the renderer, scene graph root, lights, sky, fog and the
// render loop. Other modules register per-frame update callbacks via onFrame().

export class SceneManager {
  constructor() {
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(CONFIG.fogColor, 80, CONFIG.worldSize * 0.9);

    this.clock = new THREE.Clock();
    this._frameCbs = new Set();

    this._initRenderer();
    this._initCamera();
    this._initLights();
    this._initSky();

    window.addEventListener('resize', () => this._onResize());
  }

  _initRenderer() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)); // cap for perf
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    document.getElementById('game-root').appendChild(this.renderer.domElement);
  }

  _initCamera() {
    this.camera = new THREE.PerspectiveCamera(
      60,
      window.innerWidth / window.innerHeight,
      0.1,
      CONFIG.worldSize * 1.5
    );
    this.camera.position.set(0, 12, 18);
    this.camera.lookAt(0, 0, 0);
  }

  _initLights() {
    // Hemisphere gives soft, warm ambient fill (sky color -> ground color).
    const hemi = new THREE.HemisphereLight(0xbfe3ff, 0x6b8f4e, 0.85);
    this.scene.add(hemi);

    // Key directional "sun" with shadows. On the big map the shadow frustum is
    // kept SMALL (covers ~the action around the player) and FOLLOWS the player
    // via updateSun() — a world-sized frustum would make shadows blurry/broken.
    const sun = new THREE.DirectionalLight(0xfff3da, 1.15);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const s = 130; // shadow coverage radius around the focus point
    Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 1, far: 600 });
    sun.shadow.bias = -0.0004;
    this._sunOffset = new THREE.Vector3(70, 120, 50); // direction/height of the sun
    sun.position.copy(this._sunOffset);
    this.scene.add(sun);
    this.scene.add(sun.target);
    this.sun = sun;
  }

  // Move the shadow-casting sun so its frustum stays centred on the player.
  updateSun(focus) {
    if (!focus) return;
    this.sun.target.position.set(focus.x, 0, focus.z);
    this.sun.position.set(focus.x + this._sunOffset.x, this._sunOffset.y, focus.z + this._sunOffset.z);
  }

  _initSky() {
    // Cheap vertical gradient sky via a large back-side sphere with a shader.
    const skyGeo = new THREE.SphereGeometry(CONFIG.worldSize * 1.3, 32, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        top: { value: new THREE.Color(CONFIG.skyTop) },
        bottom: { value: new THREE.Color(CONFIG.skyBottom) },
      },
      vertexShader: `
        varying vec3 vP;
        void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }
      `,
      fragmentShader: `
        varying vec3 vP; uniform vec3 top; uniform vec3 bottom;
        void main(){
          float h = normalize(vP).y * 0.5 + 0.5;
          gl_FragColor = vec4(mix(bottom, top, smoothstep(0.0,1.0,h)), 1.0);
        }
      `,
    });
    this.scene.add(new THREE.Mesh(skyGeo, skyMat));
  }

  _onResize() {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  // Register a callback run every frame with (dt, elapsed).
  onFrame(cb) {
    this._frameCbs.add(cb);
    return () => this._frameCbs.delete(cb);
  }

  start() {
    const loop = () => {
      this._raf = requestAnimationFrame(loop);
      const dt = Math.min(this.clock.getDelta(), 0.05); // clamp to avoid huge steps
      const elapsed = this.clock.elapsedTime;
      for (const cb of this._frameCbs) cb(dt, elapsed);
      this.renderer.render(this.scene, this.camera);
    };
    loop();
  }
}
