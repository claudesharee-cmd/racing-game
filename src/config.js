// Central tunables. Keeping magic numbers here makes the game easy to balance
// and keeps the gameplay modules readable.

export const CONFIG = {
  // --- Multiplayer ---
  appId: 'hidden-wheels-v1', // Trystero namespace; bumping it isolates rooms
  // Signaling strategy is a ONE-LINE switch in net.js. See that file's import.
  maxPlayers: 5, // host rejects a 6th joiner
  minPlayers: 2, // Start button enables at >= this
  transformHz: 18, // how often we broadcast our own transform (15-20 Hz)

  // --- World ---
  worldSize: 1100, // ~1100 x 1100 playable area (square, centered on origin)
  fogColor: 0xcfe8ff,
  skyTop: 0x4a90d9,
  skyBottom: 0xcdeafe,

  // --- On-foot avatar ---
  foot: {
    moveSpeed: 18, // units/sec (a touch faster so exploring the big map isn't a slog)
    turnSpeed: 3.2, // rad/sec when using A/D as turn (we use camera-relative)
    radius: 0.8,
  },

  // --- Vehicle (arcade feel) ---
  vehicle: {
    maxSpeed: 46,
    accel: 34,
    reverseSpeed: 14,
    brakeForce: 60,
    drag: 1.4, // passive deceleration
    steerSpeed: 2.4, // rad/sec at speed
    grip: 0.92, // lateral velocity damping (1 = no slide)
    mountRange: 4.5, // how close on foot you must be to press M to mount
  },

  // --- Race ---
  countdownSeconds: 3,
  vehiclesPerPlayer: 3, // host scatters this many bikes PER player (so there are plenty)
  vehicleCountMin: 3,   // floor for solo testing / 1-player rooms
  vehicleCount: 8,      // fallback if the player count is unknown

  // Race validation: a finish only counts if the player crossed START after GO
  // and passed every checkpoint IN ORDER. Trigger volumes are circles on the
  // ground plane of these radii.
  race: {
    checkpointCount: 8,    // ORDERED gates along the track (6-10)
    startRadius: 10,       // entering this after GO arms the timer
    finishRadius: 11,
    checkpointRadius: 11,  // generous so fast vehicles don't tunnel through
    wrongWayDot: 0.0,      // if dir-to-next · heading < this while moving -> WRONG WAY
  },

  // --- Track ---
  track: {
    width: 14,             // road width (units)
  },

  // --- Proximity cue for hidden vehicles ---
  // Vehicles are NOT shown on the minimap. A radar ping (audio + HUD cue) fires
  // within pingRange; the ping quickens as you close in. A vehicle is only
  // "discovered" (and then shown on the minimap) once you get within revealRange.
  proximity: {
    pingRange: 55,    // start radar pings within this distance (widened: easier to find)
    hintRange: 55,    // "signal nearby" HUD text
    revealRange: 22,  // get this close to DISCOVER (then it shows on the minimap)
    beaconRange: 600, // a soft waypoint beacon above undiscovered bikes is visible within this
  },

  // Hidden-vehicle placement constraints on the big map. Looser than before so
  // bikes are easier to come across (some sit fairly near the hub).
  hiding: {
    minFromHub: 80,    // at least this far from the start hub
    minSeparation: 65, // spread out from each other (smaller so more bikes fit)
  },
};

// Animal avatar palette — each player gets a distinct color + species so they
// are easy to tell apart at a glance.
export const ANIMALS = [
  { species: 'Fox', color: 0xe8743b },
  { species: 'Frog', color: 0x6fbf4f },
  { species: 'Panda', color: 0x2b2b2b },
  { species: 'Bunny', color: 0xe8c9d8 },
  { species: 'Bear', color: 0x9c6b3f },
];
