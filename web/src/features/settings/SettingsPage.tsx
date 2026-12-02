import { Icon } from '../../components/Icon'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { useState } from 'react'
import { ThemeSwitcher } from '../../components/ThemeSwitcher'
import api, { postAi } from '../../lib/api'
import { setAppearance, useAppearance } from '../../lib/appearance'
import type { Appearance } from '../../lib/appearance'
import { aiProviderName, appSettingsKey, useAppSettings } from '../../hooks/useAppSettings'
import { RunningHubConnection, RunningHubSetup } from '../video/RunningHubSetup'
import { runningHubApi, runningHubSettingsKey } from '../video/runningHubApi'

interface HealthData {
  status: string
  mongo: string
  llmKey: string
  rhKey: string
}

function StatusDot({ ok }: { ok: boolean }) {
  return <span className={`inline-block w-2 h-2 rounded-full ${ok ? 'bg-green-500' : 'bg-red-500'}`} />
}

export function SettingsPage() {
  const qc = useQueryClient()
  const appearance = useAppearance()
  const [modelDraft, setModelDraft] = useState<string>()
  const [showRunningHubSetup, setShowRunningHubSetup] = useState(false)
  const { data: health, isLoading: healthLoading, refetch } = useQuery<HealthData>({
    queryKey: ['health'],
    queryFn: () => api.get('/health').then(r => r.data),
    refetchInterval: 30_000,
  })
  const { data: settings } = useAppSettings()
  const runningHub = useQuery({
    queryKey: runningHubSettingsKey,
    queryFn: runningHubApi.settings,
    refetchOnMount: 'always',
  })
  const model = modelDraft ?? settings?.llmModel
  const modelChanged = model !== settings?.llmModel
  const saveModel = useMutation({
    mutationFn: (model: string) => api.put<{ llmModel: string }>('/settings/llm', { model }).then(r => r.data),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: appSettingsKey })
      setModelDraft(undefined)
    },
  })
  const llmTest = useMutation({
    mutationFn: async () => {
      try {
        await postAi('กำลังทดสอบการตอบของโมเดล AI', '/settings/llm/test')
      } catch (error) {
        const detail = isAxiosError<{ error?: string }>(error) ? error.response?.data?.error : undefined
        throw new Error(detail || 'ทดสอบการเชื่อมต่อ AI ไม่สำเร็จ')
      }
    },
  })

  return (
    <div className="min-h-screen bg-workspace">
      <div className="workspace-page mx-auto max-w-3xl space-y-5">
        <div className="flex flex-wrap items-center gap-3">
          <a href="/" className="rounded-full bg-blue-50 px-3 py-1.5 text-sm font-medium text-blue-700 hover:bg-blue-100"><Icon name="arrowLeft" className="mr-1 size-3.5" /> กลับ</a>
          <h1 className="text-xl font-semibold tracking-tight">Settings & Health</h1>
          <div className="ml-auto"><ThemeSwitcher /></div>
        </div>

        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-white p-5">
          <h2 className="font-medium"><label htmlFor="appearance">ธีมแอป</label></h2>
          <select id="appearance" value={appearance} onChange={event => setAppearance(event.target.value as Appearance)}
            className="rounded border bg-white px-3 py-1.5 text-sm">
            <option value="system">ตามระบบ</option>
            <option value="light">สว่าง</option>
            <option value="dark">มืด</option>
          </select>
        </section>

        {/* Health */}
        <div className="bg-white border rounded-xl p-5 space-y-3">
          <div className="flex justify-between items-center">
            <h2 className="font-medium">System Health</h2>
            <button onClick={() => refetch()} disabled={healthLoading}
              className="text-xs px-2 py-1 border rounded hover:bg-gray-50 disabled:opacity-40">
              {healthLoading ? '…' : 'refresh'}
            </button>
          </div>
          {health && (
            <div className="space-y-2 text-sm">
              <div className="flex items-center gap-2">
                <StatusDot ok={health.mongo === 'connected'} />
                <span>MongoDB: <span className="font-medium">{health.mongo}</span></span>
              </div>
              <div className="flex items-center gap-2">
                <StatusDot ok={health.llmKey === 'set'} />
                <span>LLM API Key: <span className="font-medium">{health.llmKey}</span></span>
              </div>
              <div className="flex items-center gap-2">
                <StatusDot ok={health.rhKey === 'set'} />
                <span>RunningHub Key: <span className="font-medium">{health.rhKey}</span></span>
              </div>
            </div>
          )}
        </div>

        {/* Settings info */}
        {settings && (
          <div className="bg-white border rounded-xl p-5 space-y-3">
            <h2 className="font-medium">การตั้งค่าปัจจุบัน</h2>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-500">AI ทุกโปรเจกต์</span>
                <span className="font-medium">{aiProviderName(settings.llmProvider)}</span>
              </div>
              <form className="flex flex-wrap items-center justify-between gap-2" onSubmit={event => {
                event.preventDefault()
                if (model && modelChanged && !saveModel.isPending) {
                  llmTest.reset()
                  saveModel.mutate(model)
                }
              }}>
                <label htmlFor="llm-model" className="text-gray-500">LLM Model</label>
                <div className="flex flex-wrap items-center gap-2">
                  <select id="llm-model" value={model} disabled={saveModel.isPending || llmTest.isPending}
                    onChange={event => {
                      setModelDraft(event.target.value)
                      saveModel.reset()
                      llmTest.reset()
                    }}
                    className="rounded border bg-white px-2 py-1.5 font-mono">
                    {settings.llmModelOptions.map(option => <option key={option} value={option}>{option}</option>)}
                  </select>
                  <button type="submit" disabled={!modelChanged || saveModel.isPending || llmTest.isPending}
                    className="rounded app-primary-action px-2.5 py-1.5 text-xs font-medium disabled:opacity-40">
                    {saveModel.isPending ? 'กำลังบันทึก…' : 'บันทึกโมเดล'}
                  </button>
                </div>
                {saveModel.isSuccess && <p role="status" className="basis-full text-xs text-green-700">บันทึกโมเดลแล้ว</p>}
                {saveModel.isError && <p role="alert" className="basis-full text-xs text-red-700">{saveModel.error.message}</p>}
              </form>
              <div className="flex justify-between">
                <span className="text-gray-500">LLM Key</span>
                <span>{settings.llmKeySet ? 'ตั้งค่าแล้ว' : 'ไม่ได้ตั้ง'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">Data Directory</span>
                <span className="font-mono text-xs">{settings.dataDir}</span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button type="button" onClick={() => llmTest.mutate()}
                disabled={!settings.llmKeySet || llmTest.isPending || saveModel.isPending || modelChanged}
                className="rounded border px-2.5 py-1.5 hover:bg-gray-50 disabled:opacity-40">
                {llmTest.isPending ? 'กำลังทดสอบ…' : 'ทดสอบการเชื่อมต่อ AI'}
              </button>
              {llmTest.isSuccess && <span role="status" className="text-green-700">เชื่อมต่อสำเร็จ</span>}
              {llmTest.isError && <span role="alert" className="text-red-700">{llmTest.error.message}</span>}
            </div>
            <p className="text-xs text-gray-400 pt-1">
              ตั้งค่าผู้ให้บริการและ API Key ได้ในไฟล์ <code>.env</code> แล้ว restart server
            </p>
          </div>
        )}

        <section className="space-y-3 rounded-xl border bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-medium">RunningHub</h2>
              {runningHub.data && <RunningHubConnection settings={runningHub.data} />}
            </div>
            <button type="button" disabled={!runningHub.data} onClick={() => setShowRunningHubSetup(true)}
              className="rounded-lg app-primary-action px-3 py-2 text-sm font-medium disabled:opacity-40">
              Setup RunningHub
            </button>
          </div>
          {runningHub.data?.workflowId && <p className="text-sm text-gray-600">Workflow ID <span className="font-mono">{runningHub.data.workflowId}</span> · ใช้ทุกโปรเจกต์</p>}
          {settings?.rhBaseUrl && <p className="break-all font-mono text-xs text-gray-500">{settings.rhBaseUrl}</p>}
          {runningHub.isLoading && <p role="status" className="text-sm text-gray-500">กำลังโหลดการตั้งค่า RunningHub…</p>}
          {runningHub.isError && <p role="alert" className="text-sm text-red-700">
            โหลดการตั้งค่า RunningHub ไม่สำเร็จ{' '}
            <button type="button" onClick={() => void runningHub.refetch()} className="underline">ลองอีกครั้ง</button>
          </p>}
        </section>
        {showRunningHubSetup && <RunningHubSetup settings={runningHub.data} onClose={() => setShowRunningHubSetup(false)} />}

        {/* Backup */}
        <div className="bg-white border rounded-xl p-5 space-y-3">
          <h2 className="font-medium">Backup</h2>
          <p className="text-sm text-gray-500">รัน <code className="font-mono bg-gray-100 px-1 rounded">npm run backup</code> ใน terminal เพื่อสำรองข้อมูล MongoDB + assets</p>
        </div>
      </div>
    </div>
  )
}
