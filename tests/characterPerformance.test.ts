import Fastify from 'fastify'
import { Types } from 'mongoose'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { callStructured } from '../src/llm/client.js'
import { Character } from '../src/models/Character.js'
import { Episode } from '../src/models/Episode.js'
import { characterRoutes } from '../src/routes/characters.js'

vi.mock('../src/llm/client.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/llm/client.js')>(), callStructured: vi.fn(),
}))

const app = Fastify()
app.register(characterRoutes)
afterAll(() => app.close())
afterEach(() => { vi.restoreAllMocks(); vi.mocked(callStructured).mockReset() })

it('uses story excerpts and writes only fields still empty when analysis finishes', async () => {
  const id = new Types.ObjectId()
  const character = { _id: id, projectId: new Types.ObjectId(), name: 'มะลิ', aliases: [], personality: 'ใจดี', voice: { pace: 'พูดช้า' } }
  vi.spyOn(Character, 'findOne').mockReturnValue({ lean: async () => character } as never)
  vi.spyOn(Character, 'findById').mockResolvedValue(character as never)
  vi.spyOn(Episode, 'find').mockReturnValue({ sort: () => ({ select: () => ({ lean: async () => [
    { number: 1, title: 'พบกัน', paragraphs: [{ text: 'มะลิยิ้มรับคำถาม' }, { text: 'เธอตอบอย่างนุ่มนวล' }] },
  ] }) }) } as never)
  const update = vi.spyOn(Character, 'updateOne').mockImplementation(async (filter, change) => {
    const field = Object.keys((change as { $set: object }).$set)[0]
    expect(filter).toHaveProperty('$or')
    return { modifiedCount: ['personality', 'voice.pace'].includes(field) ? 0 : 1 } as never
  })
  vi.mocked(callStructured).mockImplementation(async ({ user, schema }) => {
    expect(user).toContain('มะลิยิ้มรับคำถาม')
    return { data: schema.parse({ personality: 'เปลี่ยน', performanceStyle: 'ยิ้มบาง', pace: 'เร็ว', defaultEmotion: 'อ่อนโยน', speechHabits: ['พูดสุภาพ'] }), tokens: { in: 0, out: 0 } }
  })
  const response = await app.inject({ method: 'POST', url: `/characters/${id}/analyze-performance` })
  expect(response.statusCode).toBe(200)
  expect(response.json().updated).toEqual(['performanceStyle', 'voice.defaultEmotion', 'voice.speechHabits'])
  expect(update).toHaveBeenCalledTimes(5)
})
