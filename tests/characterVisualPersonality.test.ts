import Fastify from 'fastify'
import { Types } from 'mongoose'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { callStructured } from '../src/llm/client.js'
import { Character } from '../src/models/Character.js'
import { Project } from '../src/models/Project.js'
import { Episode } from '../src/models/Episode.js'
import { characterRoutes } from '../src/routes/characters.js'
import { characterReferenceSheet } from '../src/templates/referenceSheet.js'

vi.mock('../src/llm/client.js', async original => ({
  ...await original<typeof import('../src/llm/client.js')>(), callStructured: vi.fn(),
}))
vi.mock('../src/services/projectLifecycle.service.js', () => ({
  ProjectActivityError: class extends Error {},
  withProjectActivity: (_id: string, run: () => Promise<unknown>) => run(),
}))
const app = Fastify()
app.register(characterRoutes)
afterAll(() => app.close())
afterEach(() => { vi.restoreAllMocks(); vi.mocked(callStructured).mockReset() })

it('uses personality, preserves manually specified features, and retains the 2×2 layout', async () => {
  const character = { _id: new Types.ObjectId(), projectId: new Types.ObjectId(), updatedAt: new Date(),
    name: 'เดือน', personality: 'สุขุมแต่มีเมตตา', appearance: { hair: 'ผมสั้น', skin: 'ผิวขาว', inferredFields: ['skin'] }, outfits: [] }
  vi.spyOn(Character, 'findOne').mockReturnValue({ lean: async () => character } as never)
  vi.spyOn(Project, 'findById').mockReturnValue({ select: () => ({ lean: async () => ({ title: 'โลกนางฟ้า', genre: 'แฟนตาซี' }) }) } as never)
  vi.spyOn(Episode, 'findOne').mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => ({ number: 1, title: 'พบกัน', paragraphs: [{ text: 'เดือนปรากฏตัวในชุดสีเงิน' }] }) }) }) } as never)
  const update = vi.spyOn(Character, 'findOneAndUpdate').mockResolvedValue(character as never)
  vi.mocked(callStructured).mockImplementation(async ({ user, schema }) => {
    expect(JSON.parse(user)).toMatchObject({ personality: character.personality, lockedAppearance: { hair: 'ผมสั้น' } })
    expect(JSON.parse(user).story.episode.excerpts).toContain('เดือนปรากฏตัวในชุดสีเงิน')
    return { data: schema.parse({ appearance: { hair: 'ผมยาว', skin: 'ผิวสีน้ำผึ้ง', eyes: 'ตาน้ำตาล', build: 'สมส่วน' },
      appearanceBlock: 'Short hair, warm skin, brown eyes', visualPersonality: 'A composed, kindly expression', visualWardrobe: 'A silver robe' }), tokens: { in: 0, out: 0 } }
  })
  const response = await app.inject({ method: 'POST', url: `/characters/${character._id}/analyze-visual-personality` })
  expect(response.statusCode).toBe(200)
  const changes = (update.mock.calls[0][1] as { $set: Record<string, unknown> }).$set
  expect(changes).not.toHaveProperty('appearance.hair')
  expect(changes['appearance.skin']).toBe('ผิวสีน้ำผึ้ง')
  expect(changes.visualPersonality).toBe('A composed, kindly expression')
  const sheet = characterReferenceSheet('เดือน', 'Short hair', 'Formal clothes', String(changes.visualPersonality))
  expect(sheet).toContain('2×2 grid')
  expect(sheet).toContain('A composed, kindly expression')
  expect(sheet).toContain('BOTTOM RIGHT')
})
