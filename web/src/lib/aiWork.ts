import { useSyncExternalStore } from 'react'

type AiWork = { label: string; cancel: () => Promise<void> }
let active: AiWork[] = []
const listeners = new Set<() => void>()

function publish(next: AiWork[]) {
  active = next
  for (const listener of listeners) listener()
}

export function trackAiWork(item: AiWork) {
  publish([...active, item])
  return () => publish(active.filter(work => work !== item))
}

export function useActiveAiWork() {
  return useSyncExternalStore(listener => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, () => active)
}

export async function confirmAiCancellation(work: AiWork[], navigate?: () => void) {
  if (work.length && !window.confirm(navigate
    ? 'AI กำลังทำงานอยู่ ต้องการยกเลิกงานแล้วไปแท็บอื่นไหม?\nกด «ยกเลิก» เพื่ออยู่ในแท็บนี้และให้ AI ทำต่อ'
    : 'ต้องการหยุดงาน AI นี้ไหม? ผลที่บันทึกเสร็จแล้วจะยังเปิดใช้ได้')) return
  try {
    await Promise.all(work.map(item => item.cancel()))
    navigate?.()
  } catch (error) {
    window.alert(error instanceof Error ? error.message : 'ส่งคำขอยกเลิกงาน AI ไม่สำเร็จ กรุณาลองอีกครั้ง')
  }
}

export function changeAiTab(navigate: () => void) {
  if (active.length) void confirmAiCancellation(active, navigate)
  else navigate()
}
