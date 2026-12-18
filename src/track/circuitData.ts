export type Vec3Tuple = [number, number, number];

export interface TrackSection {
  id: string;
  label: string;
  x: number;
  z: number;
}

// Control points [x, height, z]:
// start straight -> banked sweeper -> chicane -> crest -> tight hairpin -> climb -> s-bend -> big banked bowl
export const MAIN_CONTROL_POINTS: Vec3Tuple[] = [
  [-200, 0, 0],
  [-60, 0, 0],
  [100, 0, 0],
  [215, 0.5, 0],
  [262, 1, 4],
  [292, 2, 36],
  [302, 3, 95],
  [298, 4, 180],
  [290, 5, 235],
  [272, 6, 290],
  [306, 7, 345],
  [272, 8, 400],
  [285, 10, 470],
  [265, 13, 540],
  [225, 18.5, 590],
  [160, 11, 626],
  [95, 7, 627],
  [30, 4, 630],
  [-40, 4, 616],
  [-75, 3, 576],
  [-40, 3, 536],
  [30, 3, 522],
  [95, 3, 526],
  [135, 3, 520],
  [152, 4, 490],
  [152, 6, 420],
  [152, 9, 320],
  [150, 12, 230],
  [140, 10, 170],
  [115, 8, 138],
  [70, 5.5, 152],
  [20, 4, 112],
  [-40, 3, 152],
  [-100, 2.6, 118],
  [-170, 2, 138],
  [-260, 1, 140],
  [-310, 0.8, 120],
  [-330, 0.5, 70],
  [-310, 0.2, 20],
  [-260, 0, 0],
];

// Half-width anchors [x, z, halfWidth]: roomy start and bowl, tight technical chicane & hairpin
export const WIDTH_ANCHORS: Vec3Tuple[] = [
  [-100, 0, 9.5],
  [271, 29, 7],
  [300, 100, 8.2],
  [306, 345, 5.8],
  [225, 590, 7.2],
  [-75, 576, 5.4],
  [152, 300, 7.4],
  [-20, 130, 6.8],
  [-330, 70, 12],
];

// Hairpin orange shortcut interior waypoints (entry/exit snapped tangentially to main loop)
export const SHORTCUT_SPEC = {
  id: 'shortcut' as const,
  entryXZ: [152, 626] as [number, number],
  exitXZ: [130, 521] as [number, number],
  interiorWaypoints: [
    [114, 7.6, 594],
    [76, 5.8, 588],
    [62, 4.8, 570],
    [92, 3.8, 548],
  ] as Vec3Tuple[],
  halfWidth: 4.0,
  accentColor: 0xf97316,
  samples: 96,
};

// Elevated cyan high road interior waypoints (cleanly starts after shortcut merge, rejoins smoothly before S-bend)
export const HIGHROAD_SPEC = {
  id: 'highroad' as const,
  entryXZ: [152, 470] as [number, number],
  exitXZ: [149, 210] as [number, number],
  interiorWaypoints: [
    [180, 9.0, 430],
    [192, 14.5, 360],
    [192, 18.2, 295],
    [176, 15.2, 246],
  ] as Vec3Tuple[],
  halfWidth: 3.8,
  accentColor: 0x22d3ee,
  samples: 96,
};

// Boost pads placed on uninterrupted sections (never overlapping branch junctions)
export const BOOST_PAD_XZ: [number, number][] = [
  [290, 110],
  [272, 410],
  [45, 522],
  [152, 350],
  [-170, 138],
];

// Pickup rows of 3
export const PICKUP_ROW_XZ: [number, number][] = [
  [200, 0],
  [298, 160],
  [316, 345],
  [235, 585],
  [-75, 576],
  [152, 385],
  [-60, 132],
  [-330, 70],
];

export const TRACK_SECTIONS: TrackSection[] = [
  { id: 'start', label: 'Start', x: -100, z: 0 },
  { id: 'sweeper', label: 'Sweeper', x: 271, z: 29 },
  { id: 'chicane', label: 'Chicane', x: 316, z: 345 },
  { id: 'crest', label: 'Crest', x: 225, z: 590 },
  { id: 'hairpin', label: 'Hairpin', x: -75, z: 576 },
  { id: 'shortcut', label: 'Shortcut', x: 76, z: 588 },
  { id: 'sbend', label: 'S-Bend', x: -20, z: 130 },
  { id: 'climb', label: 'Climb', x: 152, z: 300 },
  { id: 'highroad', label: 'High Road', x: 192, z: 330 },
  { id: 'bowl', label: 'Bowl', x: -330, z: 70 },
];
