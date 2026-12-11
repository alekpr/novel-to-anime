import Fastify from 'fastify'
import { Types } from 'mongoose'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { callStructured } from '../src/llm/client.js'
import { Scene } from '../src/models/Scene.js'
import { Episode } from '../src/models/Episode.js'
import { Character } from '../src/models/Character.js'
import { Shot } from '../src/models/Shot.js'
import { sceneRoutes } from '../src/routes/scenes.js'

vi.mock('../src/llm/client.js', async original => ({ ...await original<typeof import('../src/llm/client.js')>(), callStructured: vi.fn() }))
vi.mock('../src/llm/aiWork.js', () => ({ checkAiCancellation: vi.fn(), enqueueAiWork: (_queue: unknown, work: () => unknown) => work() }))
vi.mock('../src/queues/jobRunner.js', () => ({ queues: { llm: {} } }))
vi.mock('../src/services/sceneCameraHandoff.js', () => ({ readNeighbor: vi.fn(async (_scene, previous) => previous ? { sceneCode: 'S01', summary: 'อยู่ในห้อง' } : { sceneCode: 'S03', summary: 'ตกลงแบ่งที่นอน' }) }))
vi.mock('../src/services/projectLifecycle.service.js', () => ({ ProjectActivityError: class extends Error {}, withProjectActivity: (_id: string, work: () => unknown) => work() }))
vi.mock('../src/services/shot.service.js', () => ({ ShotGenerationError: class extends Error {}, withDramaShotWork: (_id: string, work: () => unknown) => work(), refreshFollowingDramaClipOffsets: vi.fn() }))
const app = Fastify()
app.register(sceneRoutes)
afterAll(() => app.close())
afterEach(() => { vi.restoreAllMocks(); vi.mocked(callStructured).mockReset() })

it('does not alter the script while suggesting; only confirmation saves the new scene and invalidates old shots', async () => {
  const id = new Types.ObjectId(), projectId = new Types.ObjectId(), episodeId = new Types.ObjectId(), characterId = new Types.ObjectId()
  const scene = { _id: id, projectId, episodeId, updatedAt: new Date(), order: 2, sceneCode: 'S02', characterIds: [characterId],
    summary: 'เขาให้เธอนอนพื้น', estDurationSec: 12, sourceRange: { fromParagraph: 0, toParagraph: 0 }, dramaBeat: {} }
  vi.spyOn(Scene, 'findById').mockReturnValue({ lean: async () => scene } as never)
  vi.spyOn(Episode, 'findById').mockReturnValue({ lean: async () => ({ number: 1, projectId, paragraphs: [{ idx: 0, text: 'ต้น: เธอนอนพื้นนะ' }] }) } as never)
  vi.spyOn(Character, 'find').mockReturnValue({ select: () => ({ lean: async () => [{ _id: characterId, name: 'ต้น', personality: 'สุภาพ' }] }) } as never)
  vi.spyOn(Shot, 'find').mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [] }) }) } as never)
  const update = vi.spyOn(Scene, 'updateOne').mockResolvedValue({ matchedCount: 1 } as never)
  vi.mocked(callStructured).mockImplementation(async ({ user, schema }) => {
    const request = JSON.parse(user)
    expect(request.comment).toContain('อาสานอนพื้น')
    expect(request.previous.summary).toBe('อยู่ในห้อง')
    return { data: schema.parse({ action: 'ต้นอาสานอนพื้นเอง', dialogue: [{ speakerName: 'ต้น', lineTh: 'ฉันนอนพื้นเอง', audioSource: null }],
      actionSeconds: 1, continuity: 'ยังอยู่ในห้องเดิม' }), tokens: { in: 0, out: 0 } }
  })
  const suggested = await app.inject({ method: 'POST', url: `/scenes/${id}/suggest-script`, payload: { comment: 'ให้ต้นอาสานอนพื้น' } })
  expect(suggested.statusCode).toBe(200)
  expect(suggested.json().original.dialogue[0].lineTh).toBe('เธอนอนพื้นนะ')
  expect(update).not.toHaveBeenCalled()
  const saved = await app.inject({ method: 'POST', url: `/scenes/${id}/apply-script`, payload: { proposalId: suggested.json().proposalId } })
  expect(saved.statusCode).toBe(200)
  const change = vi.mocked(Scene.updateOne).mock.calls[0][1] as { $set: Record<string, unknown> }
  expect(change.$set).toMatchObject({ scriptNeedsShots: true, shotsApproved: false, 'clips.$[].stale': true,
    scriptOverride: { action: 'ต้นอาสานอนพื้นเอง', dialogue: [{ lineTh: 'ฉันนอนพื้นเอง' }] } })
  expect((vi.mocked(Scene.updateOne).mock.calls[0][0] as { updatedAt: Date }).updatedAt).toEqual(scene.updatedAt)
})
