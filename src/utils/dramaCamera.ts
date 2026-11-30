export const DRAMA_CAMERA_ANGLES = ["frontal", "three-quarter", "side-profile", "rear", "high-angle", "low-angle", "overhead"] as const;
export type DramaCameraAngle = typeof DRAMA_CAMERA_ANGLES[number];
export const CAMERA_HEIGHTS = ["eye-level", "high-angle", "low-angle", "top-down", "ground-up"] as const;
export const CAMERA_TILTS = ["level", "dutch"] as const;
export const CAMERA_MOVEMENTS = [
  "custom", "static", "pan", "tilt", "push-in", "pull-out", "tracking", "truck", "arc",
  "crane", "handheld", "zoom-in", "zoom-out",
] as const;
export type CameraMovementType = typeof CAMERA_MOVEMENTS[number];
const movementDirections: Record<Exclude<CameraMovementType, "custom">, string> = {
  static: "Hold the camera and framing steady",
  pan: "Pan horizontally from a fixed camera position",
  tilt: "Tilt the camera up or down from a fixed position",
  "push-in": "Move the camera physically closer to the subject",
  "pull-out": "Move the camera physically away from the subject",
  tracking: "Move with the subject at a matching pace",
  truck: "Slide the camera sideways through the scene",
  arc: "Move the camera in an arc around the subject",
  crane: "Raise or lower the camera smoothly through space",
  handheld: "Use controlled handheld movement with subtle shake",
  "zoom-in": "Zoom in optically from a fixed camera position",
  "zoom-out": "Zoom out optically from a fixed camera position",
};

export function cameraMovementDirection(movement?: CameraMovementType) {
  return movement && movement !== "custom" ? `Camera movement: ${movementDirections[movement]}.` : undefined;
}

const movementPrefixes = [
  ["pan", /^(?:แพน|pan\b)/iu],
  ["tilt", /^(?:ทิลต์|tilt\b)/iu],
  ["tracking", /^(?:กล้อง(?:เคลื่อน)?ตาม|เคลื่อนตาม|tracking\b)/iu],
  ["push-in", /^(?:ดันกล้องเข้า|ดอลลี่เข้า|push[ -]in\b|dolly[ -]in\b)/iu],
  ["pull-out", /^(?:ถอยกล้องออก|ดอลลี่ออก|pull[ -]out\b|dolly[ -]out\b)/iu],
  ["truck", /^(?:เลื่อน(?:กล้อง)?ด้านข้าง|truck\b)/iu],
  ["arc", /^(?:เคลื่อน(?:กล้อง)?โค้ง|arc\b)/iu],
  ["crane", /^(?:เครน|crane\b)/iu],
  ["handheld", /^(?:แฮนด์เฮลด์|กล้องถือมือ|handheld\b)/iu],
  ["zoom-in", /^(?:ซูมเข้า|zoom[ -]in\b)/iu],
  ["zoom-out", /^(?:ซูมออก|zoom[ -]out\b)/iu],
  ["static", /^(?:กล้องนิ่ง|ตั้งกล้องนิ่ง|locked[ -]off\b|static\b)(?![^.!?\n]*(?:แล้ว|จากนั้น|ก่อน|then\b|before\b))/iu],
] as const;

export function cameraMovementFromDirection(direction?: string) {
  return direction && movementPrefixes.find(([, pattern]) => pattern.test(direction.trim()))?.[0] || undefined;
}
export const CAMERA_HEIGHT_LABELS = {
  "eye-level": "ระดับสายตา · สมจริงและเป็นธรรมชาติ",
  "high-angle": "มุมสูง · มองกดลง ให้ตัวแบบดูเล็กหรือเปราะบาง",
  "low-angle": "มุมต่ำ · มองเงยขึ้น ให้ตัวแบบดูมีอำนาจหรือน่าเกรงขาม",
  "top-down": "กดดิ่งจากด้านบน (Bird’s-Eye) · เห็นผังพื้นที่และตำแหน่ง",
  "ground-up": "เงยจากพื้น (Worm’s-Eye) · ขับความสูงและความใหญ่",
} satisfies Record<typeof CAMERA_HEIGHTS[number], string>;
export const CAMERA_TILT_LABELS = {
  level: "ขอบฟ้าตรง · ให้ภาพดูนิ่งและมั่นคง",
  dutch: "กล้องเอียง (Dutch) · สื่อความตึงเครียด ไม่มั่นคง หรือสับสน",
} satisfies Record<typeof CAMERA_TILTS[number], string>;
const heightDirections: Record<typeof CAMERA_HEIGHTS[number], string> = {
  "eye-level": "Set the camera at the subject's eye level",
  "high-angle": "Place the camera above the subject and look down",
  "low-angle": "Place the camera below the subject's eye level and look up",
  "top-down": "Look straight down from directly above the subject",
  "ground-up": "Place the camera near ground level and aim steeply upward",
};
const tiltDirections: Record<typeof CAMERA_TILTS[number], string> = {
  level: "Keep the horizon level",
  dutch: "Roll the camera so the horizon is visibly tilted",
};

export const CAMERA_FRAMINGS = [
  "extreme wide shot", "wide shot", "full shot", "medium-wide shot", "medium shot",
  "medium close-up", "close-up", "reaction close-up", "extreme close-up", "insert close-up",
] as const;
export type CameraSetup = {
  focalLengthMm: number;
  framing: typeof CAMERA_FRAMINGS[number];
  depthOfField?: string;
  height?: typeof CAMERA_HEIGHTS[number];
  tilt?: typeof CAMERA_TILTS[number];
  subjectDistanceM?: number;
};

export const PORTRAIT_DIALOGUE_MAX_FRAME_HEIGHT_M = {
  "medium close-up": 0.85,
  "close-up": 0.55,
} as const;

export function estimatePortraitFrameHeightM(focalLengthMm: number, subjectDistanceM: number): number {
  // First-order field of view at the subject, using the 36 mm height of a rotated full-frame sensor.
  return 36 * subjectDistanceM / focalLengthMm;
}

export function cameraSetupLabel(setup: CameraSetup): string {
  return `${setup.focalLengthMm} mm ${setup.framing}`;
}

export function cameraSetupDirection(setup: CameraSetup): string {
  const lens = `Camera setup: ${cameraSetupLabel(setup)} (full-frame equivalent).`;
  return [lens,
    setup.subjectDistanceM === undefined ? "" : `Camera-to-subject distance: ${setup.subjectDistanceM} m.`,
    setup.depthOfField ? `Depth of field: ${setup.depthOfField}` : "",
    ...cameraPositionDirections(setup),
  ].filter(Boolean).join(" ");
}

export function cameraPositionDirections(setup?: CameraSetup) {
  return [
    ...(setup?.height ? [`Camera height: ${heightDirections[setup.height]}.`] : []),
    ...(setup?.tilt ? [`Horizon: ${tiltDirections[setup.tilt]}.`] : []),
  ];
}

export function isVerticalCameraAngle(angle?: DramaCameraAngle) {
  return angle === "high-angle" || angle === "low-angle" || angle === "overhead";
}

export const PORTRAIT_LAYOUTS = ["single", "depth-two-shot", "over-the-shoulder", "environment", "detail"] as const;
export const PORTRAIT_LAYOUT_LABELS = {
  single: "เดี่ยว · เน้นหน้าและอารมณ์ของตัวละครคนเดียว",
  "depth-two-shot": "ภาพคู่ต่างระยะ · คนหนึ่งอยู่หน้า อีกคนอยู่หลัง เห็นปฏิกิริยาทั้งคู่",
  "over-the-shoulder": "ข้ามไหล่ · ใช้ไหล่คนหนึ่งนำสายตาไปยังอีกคน",
  environment: "เห็นพื้นที่ · ให้ฉากและตำแหน่งคนช่วยเล่าเรื่อง",
  detail: "เน้นรายละเอียด · จับมือ สิ่งของ หรือการกระทำเล็ก ๆ",
} satisfies Record<typeof PORTRAIT_LAYOUTS[number], string>;
export type PortraitFraming = {
  layout: typeof PORTRAIT_LAYOUTS[number];
  focusCharacterNames: string[];
  placement: string;
};

export function portraitFocusCount(layout?: PortraitFraming["layout"]) {
  return layout === "depth-two-shot" ? 2 : layout === "single" || layout === "over-the-shoulder" ? 1 : undefined;
}

export function fitPortraitFocus(framing: PortraitFraming, visible: readonly string[], speakers: readonly string[]) {
  const expected = portraitFocusCount(framing.layout);
  const candidates = [...new Set([...speakers, ...framing.focusCharacterNames, ...(expected === undefined ? [] : visible)])]
    .filter(name => visible.includes(name));
  return { ...framing, focusCharacterNames: candidates.slice(0, expected ?? 2) };
}

export function isPortraitRatio(ratio: string): boolean {
  const [width, height] = ratio.split(":").map(Number);
  return width > 0 && width < height;
}

export const DRAMA_CAMERA_LABELS: Record<DramaCameraAngle, string> = {
  frontal: "หน้าตรง",
  "three-quarter": "เฉียงสามส่วนสี่",
  "side-profile": "ด้านข้าง",
  rear: "ตรงจากด้านหลัง",
  "high-angle": "มุมสูง",
  "low-angle": "มุมต่ำ",
  overhead: "กดดิ่งจากด้านบน",
};

export const DRAMA_CAMERA_GUIDANCE: Record<DramaCameraAngle, string> = {
  frontal: "เห็นสีหน้าชัด สื่อความตรงไปตรงมาหรือการเผชิญหน้า",
  "three-quarter": "เห็นทั้งสีหน้าและทิศมอง เหมาะกับบทสนทนา",
  "side-profile": "เน้นเส้นสายตาและทิศทางการเคลื่อนที่",
  rear: "พาคนดูตามตัวละคร หรือเก็บสีหน้าไว้ให้สงสัย",
  "high-angle": "มองกดลง ให้ตัวแบบดูเล็กหรือเปราะบาง",
  "low-angle": "มองเงยขึ้น ให้ตัวแบบดูมีอำนาจหรือน่าเกรงขาม",
  overhead: "มองตรงลงมา เห็นผังพื้นที่และตำแหน่ง",
};

const similarAngles = [
  ["frontal", "three-quarter"],
  ["three-quarter", "side-profile"],
  ["high-angle", "overhead"],
];

export function distinctDramaAngles(a: DramaCameraAngle, b: DramaCameraAngle): boolean {
  return a !== b && !similarAngles.some(pair => pair.includes(a) && pair.includes(b));
}

const cameraAnglePatterns: readonly (readonly [DramaCameraAngle, RegExp])[] = [
  ["overhead", /overhead|top[ -]down|bird.s.eye|มุมกดดิ่ง|มุมบนตรง/iu],
  ["high-angle", /high[ -]angle|มุมสูง|กดลงชัด/iu],
  ["low-angle", /low[ -]angle|มุมต่ำ|เงยกล้อง/iu],
  ["three-quarter", /three[ -]quarter|3\/4|สามส่วนสี่|เฉียงหน้า|เฉียงข้าง/iu],
  ["side-profile", /side[ -]profile|\bprofile\b|ด้านข้าง|มุมข้าง/iu],
  ["rear", /\brear\b|จากด้านหลัง/iu],
  ["frontal", /frontal|head[ -]on|straight[ -]on|หน้าตรง|ตรงหน้า/iu],
];

export function cameraAngleFromDirection(camera = ""): DramaCameraAngle | undefined {
  return cameraAnglePatterns.find(([, pattern]) => pattern.test(camera))?.[0];
}

export function cameraDirectionMatchesAngle(camera: string, angle: DramaCameraAngle) {
  const described = cameraAngleFromDirection(camera);
  if (!described || described === angle) return true;
  // A description can specify elevation and an axis-relative viewpoint together.
  return (described === "high-angle" || described === "low-angle") &&
    cameraAnglePatterns.slice(3).find(([, pattern]) => pattern.test(camera))?.[0] === angle;
}
