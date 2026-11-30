import { useSyncExternalStore } from 'react'

export type Appearance = 'system' | 'light' | 'dark'

const storageKey = 'novel-to-anime:appearance'
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)')
const listeners = new Set<() => void>()

function readAppearance(): Appearance {
  try {
    const saved = localStorage.getItem(storageKey)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // Private browsing and storage restrictions can make localStorage unavailable.
  }
  return 'system'
}

let appearance = readAppearance()

function isDark() {
  return appearance === 'dark' || (appearance === 'system' && systemTheme.matches)
}

function applyAppearance() {
  document.documentElement.dataset.theme = isDark() ? 'dark' : 'light'
  listeners.forEach(listener => listener())
}

function updateAppearance(next: Appearance) {
  appearance = next
  applyAppearance()
}

applyAppearance()
systemTheme.addEventListener('change', applyAppearance)
window.addEventListener('storage', event => {
  if (event.key === storageKey || event.key === null) updateAppearance(readAppearance())
})

export function setAppearance(next: Appearance) {
  try {
    localStorage.setItem(storageKey, next)
  } catch {
    // The preference still applies to this page when storage is unavailable.
  }
  updateAppearance(next)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useAppearance() {
  return useSyncExternalStore(subscribe, () => appearance)
}

export function useDarkAppearance() {
  return useSyncExternalStore(subscribe, isDark)
}
