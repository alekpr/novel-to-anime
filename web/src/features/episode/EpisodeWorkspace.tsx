import { Icon } from '../../components/Icon'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { EpisodeStepper } from '../../components/EpisodeStepper'
import { AiProviderBadge } from '../../components/AiProviderBadge'
import { ThemeSwitcher } from '../../components/ThemeSwitcher'
import { ClipsStep } from '../clips/ClipsStep'
import { ExportStep } from '../export/ExportStep'
import { useImageResources } from '../images/useImageResources'
import { ImportStep } from '../import/ImportStep'
import { BibleStep } from '../bible/BibleStep'
import { ScenesStep } from '../scenes/ScenesStep'
import { ShotsStep } from '../shots/ShotsStep'
import { VideoPromptsStep } from '../video/VideoPromptsStep'
import { useEpisodeStatus } from '../../hooks/useEpisodeStatus'
import { episodesApi, projectsApi } from '../../lib/api'
import { changeAiTab } from '../../lib/aiWork'
import type { StepStatus } from '../../hooks/useEpisodeStatus'
import { ProjectStyleFields } from '../projects/ProjectStyleFields'
import { LEGACY_PROJECT_STYLE_GUIDE } from '../../../../src/utils/projectStyle'

type StepKey = 'import' | 'bible' | 'scenes' | 'shots' | 'clips' | 'video' | 'export'

const STEPS: { key: StepKey; label: string }[] = [
  { key: 'import',  label: 'นำเข้า' },
  { key: 'bible',   label: 'Bible & Ref' },
  { key: 'scenes',  label: 'Clips' },
  { key: 'shots',   label: 'Shots' },
  { key: 'clips',   label: 'Data Prompt' },
  { key: 'video',   label: 'Video Prompt' },
  { key: 'export',  label: 'Export' },
]

interface Props { projectId: string }

function ProjectSettingsDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const qc = useQueryClient()
  const { data: project } = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => projectsApi.list().then(list => list.find(p => p._id === projectId)),
  })
  const [styleGuide, setStyleGuide] = useState({ aspectRatio: '', artStyle: '', promptPrefix: '', negativePrompt: '' })

  useEffect(() => {
    if (!project) return
    const saved = project.styleGuide
    setStyleGuide({
      aspectRatio: saved?.aspectRatio ?? LEGACY_PROJECT_STYLE_GUIDE.aspectRatio,
      artStyle: saved?.artStyle ?? LEGACY_PROJECT_STYLE_GUIDE.artStyle,
      promptPrefix: saved?.promptPrefix ?? LEGACY_PROJECT_STYLE_GUIDE.promptPrefix,
      negativePrompt: saved?.negativePrompt ?? LEGACY_PROJECT_STYLE_GUIDE.negativePrompt,
    })
  }, [project])

  const save = useMutation({
    mutationFn: () => projectsApi.updateSettings(projectId, styleGuide),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['project', projectId] })
      onClose()
    },
  })

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-md p-6 space-y-4" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-base">Project Settings</h2>
          <button data-action="secondary" aria-label="ปิด" onClick={onClose} className="text-lg leading-none grid size-8 shrink-0 place-items-center"><Icon name="close" /></button>
        </div>
        <ProjectStyleFields value={styleGuide} onChange={setStyleGuide} />
        <div className="flex justify-end gap-2 pt-1">
          <button data-action="secondary" onClick={onClose} className="px-3 py-1.5 text-sm rounded">ยกเลิก</button>
          <button data-action="confirm" onClick={() => save.mutate()} disabled={save.isPending}
            className="px-4 py-1.5 text-sm rounded disabled:opacity-40">
            {save.isPending ? 'กำลังบันทึก…' : 'บันทึก'}
          </button>
        </div>
        {save.isError && <p className="text-xs text-red-600">{String(save.error)}</p>}
      </div>
    </div>
  )
}

export function EpisodeWorkspace({ projectId }: Props) {
  const { episodeId: paramEpId } = useParams<{ episodeId?: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const reviewSource = searchParams.get('review') === '1'
  const requestedStep = STEPS.find(item => item.key === searchParams.get('step'))?.key
  const qc = useQueryClient()
  const [episodeId, setEpisodeId] = useState<string | null>(paramEpId ?? null)
  const [step, setStep] = useState<StepKey>(requestedStep ?? (episodeId && !reviewSource ? 'bible' : 'import'))
  const [selectedShotsSceneId, setSelectedShotsSceneId] = useState<string | null>(() => searchParams.get('scene'))
  const [openDataPanels, setOpenDataPanels] = useState<ReadonlySet<string>>(() => new Set())
  const [dataPromptEntrySceneId, setDataPromptEntrySceneId] = useState<string | null>(null)
  const [autoStepped, setAutoStepped] = useState(false)
  const [showProjectSettings, setShowProjectSettings] = useState(false)
  const stepContent = useRef<HTMLDivElement>(null)
  const dataPromptScrollTop = useRef(0)

  useLayoutEffect(() => {
    if (stepContent.current) stepContent.current.scrollTop = step === 'clips' && !dataPromptEntrySceneId ? dataPromptScrollTop.current : 0
  }, [step, episodeId, dataPromptEntrySceneId])

  function toggleDataPanel(key: string) {
    setOpenDataPanels(current => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  // reset autoStepped เมื่อ episodeId เปลี่ยน
  useEffect(() => {
    setAutoStepped(false)
    setStep(requestedStep ?? (episodeId && !reviewSource ? 'bible' : 'import'))
  }, [episodeId, reviewSource])

  const { data: episode, isError: episodeLoadFailed } = useQuery({
    queryKey: ['episode', episodeId],
    queryFn: () => episodesApi.get(episodeId!),
    enabled: !!episodeId,
  })

  const { data: statusData, isError: statusLoadFailed } = useEpisodeStatus(episodeId)
  const imagesUnlocked = statusData?.steps.some(item => item.key === 'images' && item.status !== 'locked') ?? false
  const imageResources = useImageResources(projectId, statusData?.bible,
    !!episodeId && (step === 'bible' || step === 'shots' || imagesUnlocked),
    step === 'bible' || step === 'shots' || step === 'scenes' || step === 'clips' || step === 'video',
  )

  // auto-detect ขั้นที่เหมาะสมเมื่อเปิด episode ที่มีอยู่แล้ว (ทำครั้งเดียว)
  useEffect(() => {
    if (!statusData || autoStepped || !episodeId) return
    const firstNonApproved = !requestedStep && !reviewSource && statusData.steps.find(s =>
      s.key !== 'images' && s.status !== 'approved',
    )
    if (firstNonApproved) {
      const key = firstNonApproved.key as StepKey
      if (STEPS.some(s => s.key === key)) setStep(key)
    }
    setAutoStepped(true)
    // invalidate episode-status ทุกครั้งที่ episodeId เปลี่ยน
    qc.invalidateQueries({ queryKey: ['episode-status', episodeId] })
  }, [statusData, autoStepped, episodeId, reviewSource, qc])

  const stepStatuses: StepStatus[] = STEPS.map((s) => {
    if (statusData) {
      const found = statusData.steps.find(st => st.key === s.key)
      if (found) return found.status as StepStatus
    }
    return 'locked'
  })

  function goToStep(next: StepKey) {
    if (next === step) return
    const parallel = (step === 'bible' && next === 'scenes') || (step === 'scenes' && next === 'bible')
    changeAiTab(() => {
      if (next === 'clips') {
        const sceneId = step === 'shots' ? selectedShotsSceneId : null
        setDataPromptEntrySceneId(sceneId)
        if (sceneId) {
          setOpenDataPanels(current => new Set([
            ...[...current].filter(key => key.startsWith('clip:')),
            `scene:${sceneId}`,
          ]))
        }
      }
      setStep(next)
    }, parallel ? ['images', 'scenes'] : [])
  }

  function goNext() {
    const idx = STEPS.findIndex(s => s.key === step)
    if (idx < STEPS.length - 1) goToStep(STEPS[idx + 1].key)
  }
  const currentIdx = STEPS.findIndex(s => s.key === step)
  const returnParams = new URLSearchParams(searchParams)
  returnParams.set('step', step)
  if (selectedShotsSceneId) returnParams.set('scene', selectedShotsSceneId)
  else returnParams.delete('scene')
  const settingsUrl = `/settings?${new URLSearchParams({ returnTo: `${window.location.pathname}?${returnParams}` })}`

  return (
    <div className="flex h-dvh flex-col overflow-clip bg-workspace">
      {/* Header */}
      <div className="app-shell-bar flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3 sm:px-6">
        <a data-action="secondary" href="/" onClick={event => { event.preventDefault(); changeAiTab(() => { window.location.href = '/' }) }} className="rounded-full px-3 py-1.5 text-sm font-medium"><Icon name="arrowLeft" className="mr-1 size-3.5" /> โปรเจกต์</a>
        <span className="text-gray-400">/</span>
        <span className="font-medium text-sm">
          {episode ? `EP${episode.number} – ${episode.title}` : 'Episode'}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-3">
          <AiProviderBadge />
          <ThemeSwitcher />
          <button data-action="secondary" onClick={() => setShowProjectSettings(true)}
            className="rounded-full px-2.5 py-1.5 text-xs font-medium"><Icon name="settings" className="mr-1 size-3.5" /> Project</button>
          <a data-action="secondary" href={settingsUrl} onClick={event => { event.preventDefault(); changeAiTab(() => { window.location.href = settingsUrl }) }} className="rounded-full px-2.5 py-1.5 text-xs font-medium"><Icon name="settings" className="mr-1 size-3.5" /> Settings</a>
        </div>
      </div>

      {/* Stepper */}
      <EpisodeStepper
        steps={STEPS.map((s, i) => ({ label: s.label, status: stepStatuses[i] }))}
        current={currentIdx}
        onSelect={(i) => goToStep(STEPS[i].key)}
      />
      {imageResources.needsReconnect && (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          <span>เชื่อมโฟลเดอร์ {imageResources.folderName} อีกครั้งเพื่อใช้ภาพอ้างอิงและบันทึกวิดีโอ</span>
          <button data-action="primary" type="button" disabled={imageResources.busy !== null}
            onClick={() => void imageResources.reconnectFolder()} className="px-3 py-1.5 text-xs font-semibold">
            เชื่อมโฟลเดอร์อีกครั้ง
          </button>
        </div>
      )}
      {step !== 'bible' && imagesUnlocked && imageResources.missing > 0 && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          หาไฟล์ภาพอ้างอิงของตอนนี้ไม่เจอ {imageResources.missing} รายการ
          <button data-action="secondary" type="button" onClick={() => goToStep('bible')} className="font-medium action-inline">ดูภาพอ้างอิง</button>
        </div>
      )}

      {/* Content */}
      <div ref={stepContent}
        onScroll={event => { if (step === 'clips') dataPromptScrollTop.current = event.currentTarget.scrollTop }}
        className={`relative min-h-0 flex-1 ${step === 'scenes' || step === 'shots' ? 'overflow-clip' : 'overflow-auto overscroll-y-contain'}`}>
        {step === 'import' && (episodeId && !episode ? (
          <p className="p-6 text-sm text-gray-600">{episodeLoadFailed ? 'โหลดเนื้อหาตอนไม่สำเร็จ' : 'กำลังโหลดเนื้อหาตอน…'}</p>
        ) : (
          <ImportStep key={`import:${episodeId ?? 'new'}`} projectId={projectId} initialEpisode={episode}
            onDone={id => {
              setEpisodeId(id)
              setStep('bible')
              void qc.invalidateQueries({ queryKey: ['episode', id] })
              void qc.invalidateQueries({ queryKey: ['episode-status', id] })
              void qc.invalidateQueries({ queryKey: ['episodes', projectId] })
              if (reviewSource) setSearchParams({}, { replace: true })
            }} />
        ))}
        {episodeId && (step === 'bible' || imagesUnlocked) && (
          <div hidden={step !== 'bible'}>
            <BibleStep key={episodeId} projectId={projectId} episodeId={episodeId} statusData={statusData}
              statusLoadFailed={statusLoadFailed} resources={imageResources} onDone={goNext} />
          </div>
        )}
        {episodeId && (step === 'scenes' || imagesUnlocked) && (
          <ScenesStep
            projectId={projectId}
            episodeId={episodeId}
            key={`scenes:${episodeId}`}
            visible={step === 'scenes'}
            showProgress={step === 'scenes' || step === 'bible'}
            imageResources={imageResources}
            savedTargetDurationSec={episode?.targetDurationSec}
            onSelectScene={(id) => changeAiTab(() => { setSelectedShotsSceneId(id); setStep('shots') })}
            onSceneDeleted={id => setSelectedShotsSceneId(current => current === id ? null : current)}
            onDone={goNext}
            onImages={() => goToStep('bible')}
          />
        )}
        {step === 'shots' && episodeId && (
          <ShotsStep episodeId={episodeId} episodeNumber={episode?.number} selectedSceneId={selectedShotsSceneId}
            onSelectScene={setSelectedShotsSceneId} imageResources={imageResources} />
        )}
        {step === 'clips' && episodeId && (
          <ClipsStep episodeId={episodeId} resources={imageResources} openPanels={openDataPanels}
            entrySceneId={dataPromptEntrySceneId} onTogglePanel={toggleDataPanel} />
        )}
        {episodeId && episode && (step === 'video' || statusData?.steps.some(item => item.key === 'video' && item.status !== 'locked')) && (
          <div hidden={step !== 'video'}>
            <VideoPromptsStep key={episodeId} episodeId={episodeId} episodeNumber={episode.number}
              projectId={projectId} resources={imageResources} visible={step === 'video'}
              onImages={() => goToStep('bible')} />
          </div>
        )}
        {step === 'export' && episodeId && (
          <ExportStep episodeId={episodeId} />
        )}
      </div>

      {showProjectSettings && (
        <ProjectSettingsDialog projectId={projectId} onClose={() => setShowProjectSettings(false)} />
      )}
    </div>
  )
}
