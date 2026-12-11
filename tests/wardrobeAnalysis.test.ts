import Fastify from 'fastify'
import { Types } from 'mongoose'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { callStructured } from '../src/llm/client.js'
import { Scene } from '../src/models/Scene.js'
import { Episode } from '../src/models/Episode.js'
import { Character } from '../src/models/Character.js'
import { Location } from '../src/models/Location.js'
import { sceneRoutes } from '../src/routes/scenes.js'
import { outfitImageKeys } from '../src/utils/imageReferenceKeys.js'

vi.mock('../src/llm/client.js', async original => ({ ...await original<typeof import('../src/llm/client.js')>(), callStructured: vi.fn() }))
vi.mock('../src/llm/aiWork.js', () => ({ checkAiCancellation: vi.fn(), enqueueAiWork: (_queue: unknown, work: () => unknown) => work() }))
vi.mock('../src/queues/jobRunner.js', () => ({ queues: { llm: {} } }))
vi.mock('../src/services/projectLifecycle.service.js', () => ({ ProjectActivityError: class extends Error {}, withProjectActivity: (_id: string, work: () => unknown) => work() }))
vi.mock('../src/services/shot.service.js', () => ({ ShotGenerationError: class extends Error {}, withDramaShotWork: (_id: string, work: () => unknown) => work(), refreshFollowingDramaClipOffsets: vi.fn() }))
const app = Fastify()
app.register(sceneRoutes)
afterAll(() => app.close())
afterEach(() => { vi.restoreAllMocks(); vi.mocked(callStructured).mockReset() })

it('uses story and prior wardrobe, preserves manual choices and saves the AI reason', async () => {
  const projectId = new Types.ObjectId(), episodeId = new Types.ObjectId(), sceneId = new Types.ObjectId()
  const a = { _id: new Types.ObjectId(), name: 'ต้น', outfits: [{ name: 'ชุดนอน' }, { name: 'สูท' }] }
  const b = { _id: new Types.ObjectId(), name: 'ดาว', outfits: [{ name: 'ชุดขาว' }, { name: 'ชุดแดง' }] }
  const aKeys = outfitImageKeys({ ...a, _id: String(a._id) }), bKeys = outfitImageKeys({ ...b, _id: String(b._id) })
  const manual = { characterId: b._id, outfit: 'ชุดแดง', outfitKey: bKeys[1] }
  const scene = { _id: sceneId, projectId, episodeId, order: 2, updatedAt: new Date(), characterIds: [a._id, b._id],
    locationId: new Types.ObjectId(), sourceRange: { fromParagraph: 1, toParagraph: 1 }, dramaBeat: { wardrobe: [manual] }, shotReferenceKeys: [aKeys[1], bKeys[1]] }
  vi.spyOn(Scene, 'findById').mockReturnValue({ lean: async () => scene } as never)
  vi.spyOn(Scene, 'findOne').mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => ({ sceneCode: 'S01', locationId: scene.locationId, dramaBeat: { wardrobe: [{ characterId: a._id, outfit: 'ชุดนอน' }] } }) }) }) } as never)
  vi.spyOn(Scene, 'updateOne').mockResolvedValue({ matchedCount: 1 } as never)
  vi.spyOn(Episode, 'findById').mockReturnValue({ lean: async () => ({ number: 1, projectId, paragraphs: [{ idx: 1, text: 'ต้นยังนั่งอยู่บนเตียง' }] }) } as never)
  vi.spyOn(Character, 'find').mockReturnValue({ select: () => ({ lean: async () => [a, b] }) } as never)
  vi.spyOn(Location, 'findById').mockReturnValue({ select: () => ({ lean: async () => ({ name: 'ห้องนอน' }) }) } as never)
  vi.mocked(callStructured).mockImplementation(async ({ user, schema }) => {
    const context = JSON.parse(user)
    expect(context.scene.source).toContain('ต้นยังนั่งอยู่บนเตียง')
    expect(context.previous.sameLocation).toBe(true)
    expect(context.characters).toHaveLength(1)
    expect(context.characters[0].previousOutfit).toBe('ชุดนอน')
    return { data: schema.parse({ choices: [{ characterId: String(a._id), outfitIndex: 1, reason: 'ต่อจากฉากก่อนในห้องนอน' }] }), tokens: { in: 0, out: 0 } }
  })
  const response = await app.inject({ method: 'POST', url: `/scenes/${sceneId}/analyze-wardrobe` })
  expect(response.statusCode).toBe(200)
  const update = vi.mocked(Scene.updateOne).mock.calls[0][1] as { $set: { 'dramaBeat.wardrobe': unknown[]; shotReferenceKeys: string[] } }
  expect(update.$set['dramaBeat.wardrobe']).toEqual([manual, expect.objectContaining({ outfit: 'ชุดนอน', outfitKey: aKeys[0], source: 'auto', reason: 'ต่อจากฉากก่อนในห้องนอน' })])
  expect(update.$set.shotReferenceKeys).toEqual([aKeys[0], bKeys[1]])
})

it('saves separate before and after outfits for multiple characters and invalidates old shots', async () => {
  const sceneId = new Types.ObjectId(), projectId = new Types.ObjectId(), episodeId = new Types.ObjectId();
  const characters = ['ต้น', 'ดาว'].map(name => ({ _id: new Types.ObjectId(), name, outfits: [{ name: 'ก่อน' }, { name: 'หลัง' }] }));
  const keys = characters.map(character => outfitImageKeys({ ...character, _id: String(character._id) }));
  const scene = { projectId, episodeId, updatedAt: new Date(), characterIds: characters.map(c => c._id), dramaBeat: { wardrobe: [] }, clips: [{}], shotReferenceKeys: [] };
  vi.spyOn(Scene, 'findById').mockReturnValue({ lean: async () => scene } as never);
  vi.spyOn(Character, 'find').mockReturnValue({ select: () => ({ lean: async () => characters }) } as never);
  const update = vi.spyOn(Scene, 'updateOne').mockResolvedValue({ matchedCount: 1 } as never);
  const changes = characters.map((character, i) => ({ characterId: String(character._id), fromKey: keys[i][0], toKey: keys[i][1] }));
  const result = await app.inject({ method: 'PATCH', url: `/scenes/${sceneId}/outfit-changes`, payload: { changes } });
  expect(result.statusCode).toBe(200);
  const set = (update.mock.calls[0][1] as { $set: Record<string, unknown> }).$set;
  expect(set).toMatchObject({ 'dramaBeat.outfitChanges': changes, outfitsNeedShots: true, shotsApproved: false });
  expect(set.shotReferenceKeys).toEqual([keys[0][0], keys[0][1], keys[1][0], keys[1][1]]);
  const invalid = await app.inject({ method: 'PATCH', url: `/scenes/${sceneId}/outfit-changes`, payload: { changes: [{ ...changes[0], toKey: changes[0].fromKey }] } });
  expect(invalid.statusCode).toBe(400);
  expect(update).toHaveBeenCalledTimes(1);
});
