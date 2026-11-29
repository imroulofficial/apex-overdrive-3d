// The physical side of each car (versionCode 80, "arcade + real elements"): what it weighs,
// where its weight sits, its tyres and its aerodynamics. None of this changes a car's garage
// stats: on clean dry asphalt acceleration, top speed and braking come from the stats exactly
// as before (race/vehicle.js statsToParams). Mass and the rest decide what happens around
// them: who pushes whom in a collision, how far the body dives, squats and rolls (and how
// that shifts grip between the axles), how the tyres cope off the asphalt, and how hard the
// air pushes back (and, on the two aero cars, down).
//
//   mass        kg, with fuel and driver
//   cg          centre of gravity height above the road (m)
//   wheelbase   front to rear axle (m)
//   track       left to right wheel centres (m)
//   soft        suspension softness: how far the body moves per g (1 = a road car)
//   tyre        TYRES key: how the tyres grip off the asphalt and in the wet
//   cdA         drag area Cd x A (m^2)
//   downforce   extra grip at 250 km/h (0.22 = +22%), falling off with the square of speed
//
// Pure data, so the tests and the node harnesses (tools/qa) import it.

export const TYRES = {
  // loose: how much of a loose surface's grip loss the tyre suffers (1 = the v79 tyre, lower is
  //        better: knobbly tread digs in). wet: the same for water on the asphalt and planks.
  slick: { id: 'slick', name: 'Racing slicks', loose: 1.35, wet: 1.3 },
  performance: { id: 'performance', name: 'Performance', loose: 1.2, wet: 1.12 },
  sport: { id: 'sport', name: 'Sport', loose: 1.05, wet: 1.02 },
  touring: { id: 'touring', name: 'All-season', loose: 0.95, wet: 0.95 },
  rally: { id: 'rally', name: 'Gravel rally', loose: 0.6, wet: 0.92 },
  terrain: { id: 'terrain', name: 'All-terrain', loose: 0.55, wet: 0.88 },
};

export const CAR_PHYSICS = {
  // Lumen EV: the battery pack makes it heavy but keeps the weight low.
  'rp1-vanta': { mass: 2150, cg: 0.48, wheelbase: 2.85, track: 1.62, soft: 0.95, tyre: 'touring', cdA: 0.58, downforce: 0 },
  // Kestrel Rally: a light gravel coupe on rally tyres and long-travel springs.
  'kz-kestrel': { mass: 1230, cg: 0.52, wheelbase: 2.5, track: 1.55, soft: 1.15, tyre: 'rally', cdA: 0.72, downforce: 0 },
  // Stallion 68: iron V8 up front.
  'sv-stallion': { mass: 1640, cg: 0.56, wheelbase: 2.75, track: 1.58, soft: 1.2, tyre: 'sport', cdA: 0.82, downforce: 0 },
  // Ridgeback Trail: the tall, heavy 4x4.
  'rb-ridgeback': { mass: 2350, cg: 0.74, wheelbase: 2.85, track: 1.68, soft: 1.3, tyre: 'terrain', cdA: 0.98, downforce: 0 },
  // Aurelia GT: front-engined grand tourer.
  'ag-aurelia': { mass: 1560, cg: 0.5, wheelbase: 2.7, track: 1.6, soft: 0.9, tyre: 'sport', cdA: 0.66, downforce: 0 },
  // Vipera R: mid-engined supercar, stiff and low.
  'mz-monza': { mass: 1420, cg: 0.44, wheelbase: 2.65, track: 1.64, soft: 0.7, tyre: 'performance', cdA: 0.68, downforce: 0 },
  // Tempesta FX: open-wheel prototype, by far the lightest, wings front and rear.
  'tm-tempesta': { mass: 740, cg: 0.3, wheelbase: 3.0, track: 1.6, soft: 0.35, tyre: 'slick', cdA: 0.95, downforce: 0.22 },
  // Valkyrie GT-R: hypercar with active aero.
  'rpx-hyperion': { mass: 1480, cg: 0.42, wheelbase: 2.7, track: 1.66, soft: 0.6, tyre: 'performance', cdA: 0.72, downforce: 0.12 },
};

// A car without an entry (tests, old saves) drives as a mid-size road car.
export const DEFAULT_PHYSICS = { mass: 1500, cg: 0.5, wheelbase: 2.7, track: 1.6, soft: 1, tyre: 'touring', cdA: 0.65, downforce: 0 };

export const physicsFor = (carId) => CAR_PHYSICS[carId] ?? DEFAULT_PHYSICS;
export const tyreFor = (carId) => TYRES[physicsFor(carId).tyre] ?? TYRES.touring;
