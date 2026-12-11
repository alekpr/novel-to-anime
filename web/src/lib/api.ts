import axios from 'axios'
import type { CameraMovementType, CameraSetup, DramaCameraAngle, PortraitFraming } from '../../../src/utils/dramaCamera'
import type { OffscreenAudioSource } from '../../../src/utils/dramaDialogue'
import type { VideoReferenceSlot } from '../../../src/utils/videoClipInputs'
import type { SceneShotRevision, ShotDetailsSuggestion } from '../../../src/schemas/shotDetails'
import { trackAiWork, type AiWorkScope } from './aiWork'

const api = axios.create({ baseURL: '/api' })

api.interceptors.response.use(
  r => r,
  err => {
    const msg = err?.response?.data?.error
    if (msg) err.message = msg
    return Promise.reject(err)
  }
)

export function postAi<T>(label: string, url: string, data?: unknown, config?: Parameters<typeof api.post>[2], scope?: AiWorkScope) {
  const id = crypto.randomUUID()
  const request = api.post<T>(url, data, { ...config, headers: { ...config?.headers, 'x-ai-operation-id': id } })
  let finished = false
  const done = trackAiWork({ label, scope, cancel: async () => {
    while (!finished) {
      const { data } = await api.post<{ cancelled: boolean }>(`/ai-operations/${id}/cancel`)
      if (data.cancelled) break
      await new Promise(resolve => window.setTimeout(resolve, 100))
    }
    await request.catch(() => undefined)
  } })
  return request.finally(() => { finished = true; done() })
}

const trackedJobs = new Map<string, () => void>()

export function finishAiJob(id: string) {
  trackedJobs.get(id)?.()
  trackedJobs.delete(id)
}

function startAiJob(label: string, url: string, data: unknown, scope?: AiWorkScope) {
  const request = api.post<{ jobId: string }>(url, data).then(r => r.data.jobId)
  const done = trackAiWork({ label, scope, cancel: async () => {
    const id = await request.catch(() => undefined)
    if (id) {
      await api.post(`/jobs/${id}/cancel`)
      finishAiJob(id)
    }
  } })
  void request.then(id => { trackedJobs.set(id, done) }, done)
  return request
}

export interface Project {
  _id: string
  title: string
  language: string
  genre?: string
  createdAt: string
  deletionPending?: boolean
  storySource?: { mode: 'story' | 'outline'; episodeCount: number }
  styleGuide?: {
    artStyle?: string
    aspectRatio?: string
    promptPrefix?: string
    negativePrompt?: string
  }
}

export type CreateProjectInput = {
  title: string
  language?: string
  genre?: string
  styleGuide?: NonNullable<Project['styleGuide']>
  storySource?: NonNullable<Project['storySource']> & { text: string }
}

export interface Episode {
  _id: string
  projectId: string
  number: number
  title: string
  targetDurationSec?: number | null
  status: string
  productionStatus?: string
  paragraphs: { idx: number; text: string }[]
}

export interface Character {
  _id: string
  projectId: string
  name: string
  aliases: string[]
  role: 'main' | 'support' | 'extra' | 'monster'
  personality?: string
  visualPersonality?: string
  visualWardrobe?: string
  performanceStyle?: string
  status: 'draft' | 'approved'
  needsReview?: boolean
  firstAppearanceEp?: number
  singleImageReference?: boolean
  episodes: number[]
  appearance?: { hair?: string; skin?: string; eyes?: string; build?: string; defaultOutfit?: string; inferredFields?: string[] }
  appearanceBlock?: string
  referenceWardrobe?: string
  characterSheetPrompt?: string
  outfits?: { name: string; description: string; usesBaseReference?: boolean; referenceAppearance?: string; outfitPrompt?: string; outfitSheetPrompt?: string; usedInScenes?: string[] }[]
  voice?: {
    gender?: string; pitch?: string; timbre?: string; accent?: string; pace?: string; defaultEmotion?: string; speechHabits?: string[]; sampleLines?: string[]
    voicePrompt?: string; audioLines?: { tag: string; line: string }[]; audioReference?: string
    elevenLabsVoiceId?: string
  }
}

export interface PropObject {
  _id: string
  projectId: string
  name: string
  aliases: string[]
  category: 'weapon' | 'artifact' | 'clothing' | 'document' | 'container' | 'tool' | 'food' | 'vehicle' | 'other'
  description: string
  visualPrompt: string
  significance: string
  ownedBy: string[]
  episodes: number[]
  status: 'draft' | 'approved'
  referenceOnly?: boolean
  factionName?: string
}

type BibleEntryBase = { name: string; description: string; visualPrompt: string }
export type NewBibleEntry = BibleEntryBase & (
  { kind: 'character'; latinName: string } | { kind: 'location'; locationType: 'interior' | 'exterior' } |
  { kind: 'prop'; category: PropObject['category'] } | { kind: 'extra'; factionName?: string }
)

export const createBibleEntry = (episodeId: string, entry: NewBibleEntry) =>
  api.post<{ id: string }>(`/episodes/${episodeId}/bible-entries`, entry).then(r => r.data)

export interface Faction {
  name: string
  description: string
  costumeDescription: string
  costumePrompt: string
}

export interface Location {
  _id: string
  projectId: string
  name: string
  type: 'interior' | 'exterior'
  description?: string
  locationBlock?: string
  masterPrompt?: string
  status: 'draft' | 'approved'
  episodes: number[]
}

export interface Scene {
  _id: string
  projectId: string
  episodeId: string
  order: number
  sceneCode: string
  title: string
  summary: string
  mood: string
  estDurationSec: number
  totalDurationSec?: number
  shotCount?: number
  shotsApproved?: boolean
  shotReferenceKeys?: string[]
  scriptNeedsShots?: boolean
  outfitsNeedShots?: boolean
  scriptOverride?: { action: string; dialogue: { speakerName: string; lineTh: string; audioSource?: 'phone' | 'offscreen' }[]; continuity?: string }
  dramaBeat?: {
    adaptedTiming?: boolean
    adaptationNote?: string
    manualInsert?: boolean
    entry?: string; exit?: string; dialoguePurpose?: string; dialogueBudgetSec?: number
    cutFromPrevious?: { kind: 'action' | 'reaction' | 'interruption' | 'change'; paragraph: number; cue: string }
    actionOnlyBeats?: { paragraph: number; action: string; seconds: number; overlapWithDialogueSec?: number }[]
    addedDialogue?: { paragraph: number; position: 'before' | 'after'; speakerName: string; lineTh: string; audioSource?: OffscreenAudioSource }[]
    openingAngle?: DramaCameraAngle; closingAngle?: DramaCameraAngle; clipDurationsSec?: number[]
    supportingLocationIds?: string[]
    wardrobe?: { characterId: string; outfit: string; outfitKey?: string; source?: 'auto' | 'manual'; reason?: string }[]
    outfitChanges?: { characterId: string; fromKey: string; toKey: string }[]
  }
  clips?: Clip[]
  status: 'draft' | 'approved'
  characterIds: (string | { _id: string; name: string })[]
  locationId?: string | { _id: string; name: string } | null
  sourceRange?: { fromParagraph: number; toParagraph: number }
}

export interface Shot {
  _id: string
  updatedAt?: string
  sceneId: string
  order: number
  shotCode: string
  shotType: string
  camera: string
  cameraMovement?: string
  cameraMovementType?: CameraMovementType
  narrativePurpose?: string
  sfx?: string
  cameraAngle?: DramaCameraAngle
  cameraSetup?: CameraSetup
  portraitFraming?: PortraitFraming | null
  durationSec: number
  action: string
  characterIds?: (string | { _id: string; name: string })[]
  locationId?: string | { _id: string; name: string } | null
  propIds?: string[]
  emotion?: string
  direction?: { carryIn?: string; blocking: string; endBlocking?: string; performance: string; cut: string; backgroundActivity: string }
  dialogue: { speakerId?: string | { _id: string; name: string }; lineTh: string; tone?: string; actionDuringSpeech?: string; audioSource?: OffscreenAudioSource; source: 'original' | 'generated'; reviewed: boolean }[]
}

export type ShotDetailsDraft = Partial<ShotDetailsSuggestion['details']>

export interface Clip {
  clipCode: string
  durationSec: number
  startOffsetSec: number
  videoPrompt: string
  promptVersion: number
  reviewedPromptVersion?: number
  promptRevision?: {
    kind?: 'manual'
    comment?: string
    updatedAt: string
    sourceJobId?: string
    sourceVideoCount: number
    sourcePromptVersion?: number
    shotNumbers?: number[]
    selectedReferences?: { index: number; name: string }[]
    changedLines?: { kind: 'added' | 'removed'; text: string }[]
  }
  stale?: boolean
  referenceSlots?: VideoReferenceSlot[]
  speakerCharacterIds?: string[]
  audioReferenceSlots?: { index: number; characterId: string; subject: number; name: string }[]
}

export interface Job {
  _id: string
  projectId: string
  episodeId?: string
  stage: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'interrupted' | 'cancelled'
  progress: number
  statusMessage?: string
  error?: string
  tokens?: { in: number; out: number }
  createdAt: string
  finishedAt?: string
}

// Projects
export const projectsApi = {
  list: () => api.get<Project[]>('/projects').then(r => r.data),
  create: (data: CreateProjectInput) => (data.storySource
    ? postAi<Project>('AI กำลังจัดตอนของโปรเจกต์', '/projects', data)
    : api.post<Project>('/projects', data)).then(r => r.data),
  rename: (id: string, title: string) => api.patch<Project>(`/projects/${id}`, { title }).then(r => r.data),
  updateSettings: (id: string, styleGuide: NonNullable<Project['styleGuide']>) =>
    api.patch<Project>(`/projects/${id}`, { styleGuide }).then(r => r.data),
  delete: (id: string) => api.delete<{ deleted: true }>(`/projects/${id}`, { data: { confirm: true } }).then(r => r.data),
}

// Episodes
export const episodesApi = {
  list: (projectId: string) => api.get<Episode[]>(`/projects/${projectId}/episodes`).then(r => r.data),
  create: (projectId: string, data: { number: number; title: string; text: string }) =>
    api.post<Episode>(`/projects/${projectId}/episodes`, data).then(r => r.data),
  get: (id: string) => api.get<Episode>(`/episodes/${id}`).then(r => r.data),
  runStage: (id: string, stage: string, opts?: { targetDurationSec?: number | null; regenerateAll?: boolean; confirmBibleRerun?: boolean }) =>
    startAiJob(({ S1: 'AI กำลังสร้าง Story Bible', S2: 'AI กำลังแบ่งคลิป', S3: 'AI กำลังสร้าง Shots ทั้งตอน', S5: 'AI กำลังตรวจคุณภาพ' })[stage] ?? 'AI กำลังทำงาน', `/episodes/${id}/run/${stage}`, opts ?? {}, stage === 'S2' ? 'scenes' : undefined),
}

// Characters
export type NewCharacterOutfit = { name: string; description: string; outfitPrompt?: string }

export const charactersApi = {
  list: (projectId: string) => api.get<Character[]>(`/projects/${projectId}/characters`).then(r => r.data),
  addOutfit: (id: string, input: NewCharacterOutfit) => api.post<Character>(`/characters/${id}/outfits`, input).then(r => r.data),
  merge: (projectId: string, sourceId: string, targetId: string) =>
    api.post<{ targetId: string; imageMappings: { from: string; to: string }[] }>(
      `/projects/${projectId}/characters/merge`, { sourceId, targetId },
    ).then(r => r.data),
  update: (id: string, data: Partial<Character>) => api.patch<Character>(`/characters/${id}`, data).then(r => r.data),
  analyzePerformance: (id: string) => postAi<{ updated: string[]; character: Character }>('AI กำลังวิเคราะห์บุคลิกและการแสดง', `/characters/${id}/analyze-performance`).then(r => r.data),
  analyzeVisualPersonality: (id: string, episodeNumber?: number) => postAi<Character>('AI กำลังออกแบบตัวละครจากบุคลิก', `/characters/${id}/analyze-visual-personality`, { episodeNumber }, undefined, 'images').then(r => r.data),
  approve: (id: string) => api.post<Character>(`/characters/${id}/approve`).then(r => r.data),
  delete: (id: string) => api.delete(`/characters/${id}`).then(r => r.data),
  generateOutfitPrompts: (id: string) => postAi<{ updated: number; character: Character }>('AI กำลังเขียนพรอมป์ชุด', `/characters/${id}/generate-outfit-prompts`, undefined, undefined, 'images').then(r => r.data),
  regenerateAppearance: (id: string, episodeNumber?: number) => postAi<Character>(
    'AI กำลังออกแบบชุดให้เข้ากับเรื่อง', `/characters/${id}/regenerate-appearance`, { episodeNumber }, undefined, 'images',
  ).then(r => r.data),
  resetAppearance: (id: string) => postAi<Character>('AI กำลังคืนรูปลักษณ์จากต้นฉบับ', `/characters/${id}/reset-appearance`, undefined, undefined, 'images').then(r => r.data),
  regenerateVoicePrompt: (id: string) => postAi<Character>('AI กำลังเขียนพรอมป์เสียง', `/characters/${id}/regenerate-voice-prompt`, undefined, undefined, 'images').then(r => r.data),
  fixUnknown: (id: string) => api.post<Character>(`/characters/${id}/fix-unknown`).then(r => r.data),
  uploadAudio: (id: string, file: File) => {
    const form = new FormData(); form.append('audio', file)
    return api.post<{ audioReference: string }>(`/characters/${id}/audio-reference`, form).then(r => r.data)
  },
  deleteAudio: (id: string) => api.delete(`/characters/${id}/audio-reference`).then(r => r.data),
}

// Factions
export const factionsApi = {
  list: (projectId: string) => api.get<Faction[]>(`/projects/${projectId}/factions`).then(r => r.data),
  create: (projectId: string, data: Partial<Faction> & { name: string }) =>
    api.post<Faction[]>(`/projects/${projectId}/factions`, data).then(r => r.data),
  update: (projectId: string, name: string, data: Partial<Faction>) =>
    api.patch<Faction[]>(`/projects/${projectId}/factions/${encodeURIComponent(name)}`, data).then(r => r.data),
  delete: (projectId: string, name: string) =>
    api.delete<Faction[]>(`/projects/${projectId}/factions/${encodeURIComponent(name)}`).then(r => r.data),
}

// Props
export const propsApi = {
  list: (projectId: string) => api.get<PropObject[]>(`/projects/${projectId}/props`).then(r => r.data),
  update: (id: string, data: Partial<PropObject>) => api.patch<PropObject>(`/props/${id}`, data).then(r => r.data),
  approve: (id: string) => api.post<PropObject>(`/props/${id}/approve`).then(r => r.data),
  delete: (id: string) => api.delete(`/props/${id}`).then(r => r.data),
}

// Locations
export const locationsApi = {
  list: (projectId: string) => api.get<Location[]>(`/projects/${projectId}/locations`).then(r => r.data),
  update: (id: string, data: Partial<Location>) => api.patch<Location>(`/locations/${id}`, data).then(r => r.data),
  approve: (id: string) => api.post<Location>(`/locations/${id}/approve`).then(r => r.data),
  regeneratePrompts: (id: string) => postAi<Location>('AI กำลังเขียนพรอมป์สถานที่', `/locations/${id}/regenerate-prompts`, undefined, undefined, 'images').then(r => r.data),
  resetPrompts: (id: string) => postAi<Location>('AI กำลังเขียนพรอมป์สถานที่จากต้นฉบับ', `/locations/${id}/reset-prompts`, undefined, undefined, 'images').then(r => r.data),
}

// Scenes
export type SceneInsertInput = {
  afterSceneId?: string
  beforeSceneId?: string
  title: string
  summary: string
  durationSec: number
  timeOfDay?: string
  locationId?: string
  characterIds: string[]
  dialogue: { speakerId: string; lineTh: string }[]
}

export const scenesApi = {
  list: (episodeId: string) => api.get<Scene[]>(`/episodes/${episodeId}/scenes`).then(r => r.data),
  analyzeWardrobe: (sceneId: string) => api.post(`/scenes/${sceneId}/analyze-wardrobe`).then(r => r.data),
  saveOutfitChanges: (sceneId: string, changes: { characterId: string; fromKey: string; toKey: string }[]) =>
    api.patch(`/scenes/${sceneId}/outfit-changes`, { changes }).then(r => r.data),
  suggestScript: (sceneId: string, comment: string) => postAi<ScriptProposal>('AI กำลังวิเคราะห์และเสนอบทใหม่', `/scenes/${sceneId}/suggest-script`, { comment }).then(r => r.data),
  applyScript: (sceneId: string, proposalId: string) => api.post(`/scenes/${sceneId}/apply-script`, { proposalId }).then(r => r.data),
  saveWardrobe: (sceneId: string, wardrobe: { characterId: string; outfitKey: string | null }[]) =>
    api.patch(`/scenes/${sceneId}/wardrobe`, { wardrobe }).then(r => r.data),
  insert: (episodeId: string, input: SceneInsertInput) =>
    api.post<{ id: string; sceneCode: string }>(`/episodes/${episodeId}/scenes/insert`, input).then(r => r.data),
  remove: (episodeId: string, sceneId: string) => api.delete<void>(`/episodes/${episodeId}/scenes/${sceneId}`).then(() => undefined),
  update: (id: string, data: Partial<Scene>) => api.patch<Scene>(`/scenes/${id}`, data).then(r => r.data),
}

export type ScriptProposal = {
  proposalId: string; durationSec?: number; fits: boolean
  original: { action: string; dialogue: { speakerName: string; lineTh: string }[] }
  proposal: { action: string; dialogue: { speakerName: string; lineTh: string }[]; continuity: string; speechSeconds: number; actionSeconds: number; minimumSeconds: number }
}

// Shots
export const shotApprovalKey = (episodeId: string) => ['approve-scene-shots', episodeId]

export type ShotTimingPlan = {
  baseClipDurationSec: number
  shots: { id: string; updatedAt?: string; durationSec: number }[]
}

export const shotsApi = {
  list: (sceneId: string) => api.get<Shot[]>(`/scenes/${sceneId}/shots`).then(r => r.data),
  saveReferences: (sceneId: string, referenceKeys: string[], editedOutfitIds: string[]) =>
    api.patch<{ referenceKeys: string[] }>(`/scenes/${sceneId}/shot-references`, { referenceKeys, editedOutfitIds }).then(r => r.data),
  saveTiming: (sceneId: string, plan: ShotTimingPlan) =>
    api.patch<{ durationSec: number }>(`/scenes/${sceneId}/shot-timing`, plan).then(r => r.data),
  update: (id: string, data: Partial<Shot>, updatedAt?: string) => api.patch<Shot>(`/shots/${id}`, data,
    updatedAt ? { headers: { 'If-Match': JSON.stringify(updatedAt) } } : undefined).then(r => r.data),
  suggestDetails: (id: string, data: { feedback: string; draft: ShotDetailsDraft; updatedAt?: string }) =>
    postAi<ShotDetailsSuggestion>('AI กำลังเสนอรายละเอียดช็อต', `/shots/${id}/suggest-details`, data).then(r => r.data),
  suggestSceneDetails: (sceneId: string, feedback: string, referenceKeys: string[], references?: { labels: string[]; jpeg: string },
    durationSec?: number, editedOutfitIds?: string[]) =>
    postAi<SceneShotRevision>('AI กำลังเสนอรายละเอียดทั้งซีน', `/scenes/${sceneId}/suggest-shot-details`,
      { feedback, referenceKeys, references, durationSec, editedOutfitIds }).then(r => r.data),
  applySceneDetails: (sceneId: string, revisionId: string) =>
    api.post<{ saved: boolean }>(`/scenes/${sceneId}/apply-shot-details`, { revisionId }).then(r => r.data),
  updateDialogue: (id: string, idx: number, data: { reviewed?: boolean; lineTh?: string; tone?: string; actionDuringSpeech?: string }) =>
    api.patch<Shot>(`/shots/${id}/dialogue/${idx}`, data).then(r => r.data),
  removeGeneratedDialogue: (id: string, idx: number, lineTh: string) =>
    api.delete<Shot>(`/shots/${id}/dialogue/${idx}`, { data: { lineTh } }).then(r => r.data),
  reviewAll: (id: string) => api.post<Shot>(`/shots/${id}/review-dialogue`).then(r => r.data),
  generateDialogue: (id: string) => postAi<Shot>('AI กำลังเขียนบทพูด', `/shots/${id}/generate-dialogue`).then(r => r.data),
  directDialogue: (id: string) => postAi<Shot>('AI กำลังปรับการแสดง', `/shots/${id}/generate-dialogue`, { performanceOnly: true }).then(r => r.data),
  approveScene: (sceneId: string, refreshPrompt = false) => (refreshPrompt ? postAi<ShotApproval>('AI กำลังอัปเดต Video Prompt', `/scenes/${sceneId}/approve-shots`) : api.post<ShotApproval>(`/scenes/${sceneId}/approve-shots`)).then(r => r.data),
  generateForScene: (sceneId: string, referenceKeys?: string[], references?: { labels: string[]; jpeg: string }) => postAi<{
    shotCount: number
    tokensIn: number
    tokensOut: number
    durationAdjustment?: { fromSec: number; toSec: number }
  }>(
    'AI กำลังสร้าง Shots ของซีนนี้', `/scenes/${sceneId}/generate-shots`, { referenceKeys, references }
  ).then(r => r.data),
}

type ShotApproval = {
  shotCount: number
  timingAdjustments?: { order: number; fromSec: number; toSec: number }[]
  promptStatus: 'updated' | 'unchanged' | 'failed'
  promptError?: string
}

// Jobs
export const jobsApi = {
  get: (id: string) => api.get<Job>(`/jobs/${id}`).then(r => r.data),
}

export function isActiveJob(job: Job) { return job.status === 'queued' || job.status === 'running' }

// Prompts / Clips
export const promptsApi = {
  generateScene: (sceneId: string) =>
    postAi('AI กำลังสร้าง Video Prompt', `/scenes/${sceneId}/generate-prompt`).then(r => r.data),
  generateAll: (episodeId: string, missingOnly = false) =>
    postAi<{ total: number; results: { sceneCode: string; clipCount: number; errors: string[] }[] }>(
      missingOnly ? 'AI กำลังสร้างพรอมป์ที่เหลือ' : 'AI กำลังสร้างพรอมป์ทั้งตอน',
      `/episodes/${episodeId}/generate-all-prompts`, { missingOnly }).then(r => r.data),
  getClips: (sceneId: string) =>
    api.get<{ clips: Clip[] }>(`/scenes/${sceneId}/clips`).then(r => r.data),
  reviewClip: (sceneId: string, clipCode: string, input: { passed: boolean; promptVersion: number }) =>
    api.patch<{ passed: boolean }>(`/scenes/${sceneId}/clips/${encodeURIComponent(clipCode)}/review`, input).then(r => r.data),
  saveClipPrompt: (sceneId: string, clipCode: string, input: { videoPrompt: string; promptVersion: number; referenceSelection?: ({ existingIndex: number } | { resourceKey: string })[] }) =>
    api.patch<Pick<Clip, 'videoPrompt' | 'promptVersion' | 'promptRevision' | 'referenceSlots'>>(
      `/scenes/${sceneId}/clips/${encodeURIComponent(clipCode)}/prompt`, input).then(r => r.data),
}

// Optimize (S7)
export interface OptimizeResult {
  analysisReport: string
  mappingTable: string
  timingReport: string
  optimizedClips: string[]
  elevenLabsScript: string
  bgmSpec: string
  validationReport: string
  raw: string
}

export const optimizeApi = {
  getScene: (sceneId: string) => api.get<OptimizeResult | null>(`/scenes/${sceneId}/optimized`).then(r => r.data),
  optimizeScene: (sceneId: string, maxClipSec?: number, imageRefFormat?: '@Image' | '<Picture>') =>
    postAi<OptimizeResult>('AI กำลังปรับพรอมป์', `/scenes/${sceneId}/optimize`, { maxClipSec, imageRefFormat }).then(r => r.data),
  getEpisode: (episodeId: string) =>
    api.get<Array<{ _id: string; sceneCode: string; title: string; hasOptimized: boolean; clipCount: number; optimizedClips: OptimizeResult | null }>>(`/episodes/${episodeId}/optimized`).then(r => r.data),
}

// BGM
export const bgmApi = {
  get: (sceneId: string) => api.get<{ bgmPrompt: string | null }>(`/scenes/${sceneId}/bgm`).then(r => r.data.bgmPrompt),
  generate: (sceneId: string) => postAi<{ bgmPrompt: string }>('AI กำลังเขียนพรอมป์เสียงประกอบ', `/scenes/${sceneId}/generate-bgm`).then(r => r.data.bgmPrompt),
}

export interface MusicCue {
  cueNumber: number
  title: string
  scenes: string[]
  startSec: number
  endSec: number
  durationSec: number
  emotionalArc: string
  instrumentation: string
  tempo: string
  dynamics: string
  rationale: string
  prompt: string
  audioUrl?: string
}
export interface EpisodeBgmAnalysis {
  overallArc: string
  cues: MusicCue[]
}
export const episodeBgmApi = {
  get: (episodeId: string) => api.get<{ analysis: EpisodeBgmAnalysis | null }>(`/episodes/${episodeId}/bgm-analysis`).then(r => r.data.analysis),
  analyze: (episodeId: string) => postAi<{ analysis: EpisodeBgmAnalysis }>('AI กำลังวิเคราะห์เสียงประกอบ', `/episodes/${episodeId}/analyze-bgm`).then(r => r.data.analysis),
  generateCue: (episodeId: string, cueNumber: number, prompt: string, durationSec: number) =>
    postAi<{ url: string; requestedDurationSec: number; actualDurationSec: number }>(
      'AI กำลังสร้างดนตรีประกอบ', `/episodes/${episodeId}/generate-lyria-cue`, { cueNumber, prompt, durationSec }
    ).then(r => r.data),
}

// Dialogue Script
export const dialogueApi = {
  get: (sceneId: string) => api.get<{ dialogueScript: string | null }>(`/scenes/${sceneId}/dialogue-script`).then(r => r.data.dialogueScript),
  generate: (sceneId: string) => postAi<{ dialogueScript: string }>('AI กำลังวิเคราะห์บทสนทนา', `/scenes/${sceneId}/generate-dialogue-script`).then(r => r.data.dialogueScript),
}

// ElevenLabs
export interface ElevenLabsVoice {
  voiceId: string
  name: string
  category?: string
  previewUrl?: string
  labels?: Record<string, string>
}
export interface ElevenLabsLine {
  shotNum: number
  startSec: number
  endSec: number
  speakerName: string
  speakerId: string
  voiceId: string
  text: string
  tone?: string
  availableTags: string[]
}
export interface ElevenLabsSpeaker {
  name: string
  voiceId: string | null
  availableTags: string[]
}
export const elevenLabsApi = {
  listVoices: () => api.get<{ voices: ElevenLabsVoice[] }>('/elevenlabs/voices').then(r => r.data.voices),
  setVoice: (charId: string, voiceId: string) =>
    api.post<Character>(`/characters/${charId}/set-elevenlabs-voice`, { voiceId }).then(r => r.data),
  getLines: (sceneId: string) =>
    api.get<{ lines: ElevenLabsLine[]; speakers: ElevenLabsSpeaker[] }>(`/scenes/${sceneId}/elevenlabs-lines`).then(r => r.data),
  generateAudio: (sceneId: string, opts?: { stability?: number; similarityBoost?: number; style?: number }) =>
    postAi<{ results: { speakerName: string; shotNum: number; text: string; filePath: string }[] }>(
      'AI กำลังสร้างเสียงบทพูด', `/scenes/${sceneId}/generate-elevenlabs-audio`, opts ?? {}).then(r => r.data.results),
}

export default api
