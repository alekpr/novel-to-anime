export const LEGACY_PROJECT_STYLE_GUIDE = {
  artStyle: "anime cel-shaded",
  aspectRatio: "16:9",
  promptPrefix: "DY",
  negativePrompt: "",
};

export type ProjectStyleDraft = typeof LEGACY_PROJECT_STYLE_GUIDE;

export const NEW_PROJECT_STYLE_GUIDE: ProjectStyleDraft = {
  ...LEGACY_PROJECT_STYLE_GUIDE,
  artStyle: "Ultra-realistic Live-action Cinematic",
};
