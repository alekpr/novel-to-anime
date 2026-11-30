import { pictureReferenceIndices } from '../../../../src/utils/videoClipInputs'

const extraRefsLine = /^Additional image references: (?:<Picture \d+>)(?:, <Picture \d+>)*\.(?:\r?\n|$)/m
const dialogue = /(<d>(?:(?!<\/?d\b)[\s\S])*<\/d>)/gi
const pictureTag = /<Picture\s+(\d+)>|@Image\s*(\d+)\b/gi

export function updateDraftPictures(prompt: string, previous: readonly string[], next: readonly string[]) {
  const numbering = new Map(next.map((key, index) => [key, index + 1]))
  const rewritten = prompt.split(dialogue).map((part, i) => i % 2 ? part : part.replace(extraRefsLine, '')
    .replace(pictureTag, (token, picture, image) => {
      const oldIndex = Number(picture ?? image)
      const key = previous[oldIndex - 1]
      if (!key) return token
      const number = numbering.get(key)
      if (!number) return ''
      return number === oldIndex ? token : picture === undefined ? `@Image ${number}` : `<Picture ${number}>`
    }).replace(/^Shot reference: Use  for [^\r\n]*(?:\r?\n|$)/gm, '')).join('')

  const used = pictureReferenceIndices(rewritten)
  const additional = next.flatMap((_, i) => used.has(i + 1) ? [] : [`<Picture ${i + 1}>`])
  if (!additional.length) return rewritten
  const firstBreak = rewritten.indexOf('\n')
  const start = firstBreak === -1 ? rewritten.length : firstBreak + 1
  const before = rewritten.slice(0, start)
  return `${before}${before.endsWith('\n') ? '' : '\n'}Additional image references: ${additional.join(', ')}.\n${rewritten.slice(start)}`
}
