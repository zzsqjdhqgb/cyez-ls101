// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  InterfaceApplication,
  InterfaceDef,
  PublishedInterfaceSummary
} from '@ls101/interface-editor'
import type {
  BuiltinInterfaceApplication,
  BuiltinRemovalPlan,
  BuiltinReconciliationResult,
  BuiltinUpdatePlan,
  BundledInterfaceSource
} from '@ls101/interface-editor/builtin'
import type { ExamLibraryRepository } from '@ls101/exam-library'
import type { SchemaRepository } from '@ls101/schema-editor'
import type { SubmissionLibraryRepository } from '@ls101/submission-library'
import type { TemplateApplication } from '@ls101/template-editor'
import { ExamLibraryProvider } from '../features/exams/ExamLibraryProvider'
import { BuiltinInterfaceMaintenanceDialog } from '../features/interfaces/BuiltinInterfaceMaintenanceDialog'
import {
  BuiltinInterfaceMaintenanceCoordinator,
  INTERFACE_BUILTINS_CHANGED_EVENT,
  type BuiltinInterfaceMaintenance
} from '../features/interfaces/BuiltinInterfaceMaintenance'
import { InterfaceApplicationProvider } from '../features/interfaces/InterfaceApplicationProvider'
import { SchemaApplicationProvider } from '../features/schemas/SchemaApplicationProvider'
import { SubmissionLibraryProvider } from '../features/submissions/SubmissionLibraryProvider'
import { TemplateApplicationProvider } from '../features/templates/TemplateApplicationProvider'
import { WorkbenchPage } from '../pages/WorkbenchPage'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const previous: InterfaceDef = {
  id: `sha256:${'a'.repeat(64)}`,
  name: '旧版听说题型',
  description: '旧版说明',
  prompts: [{ name: '基础出题要求', content: '生成旧版题型' }],
  fields: {
    order: ['title'],
    nodes: {
      title: {
        type: 'text',
        varName: 'titleText',
        description: '标题',
        example: '校园生活'
      }
    }
  }
}

const next: InterfaceDef = {
  ...previous,
  id: `sha256:${'b'.repeat(64)}`,
  name: '新版听说题型',
  description: '新版说明'
}

const updatePlan: BuiltinUpdatePlan = {
  builtinKey: 'speaking',
  previous,
  next,
  kind: 'manual'
}

const invalidPlan: BuiltinUpdatePlan = {
  ...updatePlan,
  kind: 'invalid-contract'
}

const removalPlan: BuiltinRemovalPlan = {
  kind: 'removal',
  builtinKey: 'removed',
  previous,
  instanceIds: ['10000000-0000-4000-8000-000000000001'],
  referenceCount: 2
}

describe('BuiltinInterfaceMaintenanceCoordinator', () => {
  it('initializes once, publishes pending plans, resolves them, and dispatches refresh events', async () => {
    const result: BuiltinReconciliationResult = {
      applied: [],
      pending: [updatePlan, removalPlan]
    }
    const reconcile = vi.fn().mockResolvedValue(result)
    const apply = vi.fn().mockResolvedValue(undefined)
    const applyRemoval = vi.fn().mockResolvedValue(undefined)
    const application = {
      reconcile,
      apply,
      applyRemoval
    } as unknown as BuiltinInterfaceApplication
    const source = { loadAll: vi.fn().mockResolvedValue([]) } as BundledInterfaceSource
    const coordinator = new BuiltinInterfaceMaintenanceCoordinator(application, source)
    const listener = vi.fn()
    const unsubscribe = coordinator.subscribe(listener)
    const dispatch = vi.spyOn(window, 'dispatchEvent')

    const first = coordinator.initialize()
    expect(await first).toEqual(result)
    expect(await coordinator.initialize()).toBe(result)
    expect(reconcile).toHaveBeenCalledOnce()
    expect(coordinator.getSnapshot()).toEqual([updatePlan, removalPlan])
    expect(listener).toHaveBeenCalledOnce()

    await coordinator.resolve(updatePlan, 'migrate')
    expect(apply).toHaveBeenCalledWith(updatePlan, 'migrate')
    expect(coordinator.getSnapshot()).toEqual([removalPlan])
    expect(dispatch).toHaveBeenCalledWith(expect.any(Event))

    await coordinator.resolve(removalPlan, 'backup-old')
    expect(applyRemoval).toHaveBeenCalledWith(removalPlan, 'backup-old')
    expect(coordinator.getSnapshot()).toEqual([])
    expect(dispatch).toHaveBeenCalledTimes(2)

    unsubscribe()
    coordinator.dismiss(updatePlan)
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('rejects choices that do not match the pending plan kind', async () => {
    const application = {
      reconcile: vi.fn(),
      apply: vi.fn(),
      applyRemoval: vi.fn()
    } as unknown as BuiltinInterfaceApplication
    const source = { loadAll: vi.fn() } as unknown as BundledInterfaceSource
    const coordinator = new BuiltinInterfaceMaintenanceCoordinator(application, source)

    await expect(coordinator.resolve(updatePlan, 'delete' as never)).rejects.toThrow(
      'Invalid update choice'
    )
    await expect(coordinator.resolve(invalidPlan, 'migrate')).rejects.toThrow(
      'Invalid update choice'
    )
    await expect(coordinator.resolve(removalPlan, 'migrate' as never)).rejects.toThrow(
      'Invalid removal choice'
    )
    expect(application.apply).not.toHaveBeenCalled()
    expect(application.applyRemoval).not.toHaveBeenCalled()
  })

  it('keeps a plan pending when applying it fails', async () => {
    const application = {
      reconcile: vi.fn().mockResolvedValue({ applied: [], pending: [updatePlan] }),
      apply: vi.fn().mockRejectedValue(new Error('迁移失败')),
      applyRemoval: vi.fn()
    } as unknown as BuiltinInterfaceApplication
    const source = { loadAll: vi.fn() } as unknown as BundledInterfaceSource
    const coordinator = new BuiltinInterfaceMaintenanceCoordinator(application, source)
    const listener = vi.fn()
    coordinator.subscribe(listener)

    const result = await coordinator.initialize()
    expect(result.pending).toEqual([updatePlan])

    await expect(coordinator.resolve(updatePlan, 'migrate')).rejects.toThrow('迁移失败')
    expect(coordinator.getSnapshot()).toEqual([updatePlan])
    expect(listener).toHaveBeenCalledOnce()
  })
})

describe('BuiltinInterfaceMaintenanceDialog', () => {
  it('offers migration and backup choices for a structural update', async () => {
    const resolve = vi.fn().mockResolvedValue(undefined)
    const maintenance = maintenanceFor(updatePlan, resolve)

    render(<BuiltinInterfaceMaintenanceDialog maintenance={maintenance} />)

    expect(screen.getByRole('heading', { name: '内置题型需要迁移' })).toBeInTheDocument()
    expect(screen.getByText('新版听说题型')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '迁移并更新' }))
    await waitFor(() => expect(resolve).toHaveBeenCalledWith(updatePlan, 'migrate'))

    fireEvent.click(screen.getByRole('button', { name: '保留旧版' }))
    await waitFor(() => expect(resolve).toHaveBeenCalledWith(updatePlan, 'backup-old'))
  })

  it('dismisses or backs up an invalid-contract update without offering migration', async () => {
    const resolve = vi.fn().mockResolvedValue(undefined)
    const dismiss = vi.fn()
    const maintenance = maintenanceFor(invalidPlan, resolve, dismiss)

    render(<BuiltinInterfaceMaintenanceDialog maintenance={maintenance} />)

    expect(screen.getByRole('heading', { name: '内置题型无法自动更新' })).toBeInTheDocument()
    expect(
      screen.getByText(
        '新版本更改了变量名称或类型，无法迁移现有题组。可以把旧版本保留为用户题型并启用新版，或暂不更新（依赖新版的内置模板将暂不可用）。'
      )
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '迁移并更新' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '保留旧版并启用新版' }))
    await waitFor(() => expect(resolve).toHaveBeenCalledWith(invalidPlan, 'backup-old'))
    fireEvent.click(screen.getByRole('button', { name: '知道了' }))
    expect(dismiss).toHaveBeenCalledWith(invalidPlan)
  })

  it('shows an apply error and allows retrying the same choice', async () => {
    const resolve = vi
      .fn()
      .mockRejectedValueOnce(new Error('内置题型处理失败'))
      .mockResolvedValueOnce(undefined)
    const maintenance = maintenanceFor(removalPlan, resolve)

    render(<BuiltinInterfaceMaintenanceDialog maintenance={maintenance} />)

    fireEvent.click(screen.getByRole('button', { name: '保留旧版' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('内置题型处理失败')
    fireEvent.click(screen.getByRole('button', { name: '保留旧版' }))
    await waitFor(() => expect(resolve).toHaveBeenCalledTimes(2))
  })
})

describe('WorkbenchPage builtin refresh', () => {
  it('reloads published Interface counts when builtin maintenance finishes', async () => {
    const summary = (id: string): PublishedInterfaceSummary => ({
      interfaceId: `sha256:${id.repeat(64)}`,
      name: `题型 ${id}`,
      description: '',
      source: { type: 'published' },
      instanceCount: 0
    })
    const listPublished = vi
      .fn()
      .mockResolvedValueOnce([summary('1')])
      .mockResolvedValueOnce([summary('1'), summary('2')])
    const interfaces = {
      browser: {
        listPublished,
        listDrafts: vi.fn().mockResolvedValue([])
      }
    } as unknown as InterfaceApplication
    const exams = { listRecords: vi.fn().mockResolvedValue([]) } as unknown as ExamLibraryRepository
    const submissions = {
      listEntries: vi.fn().mockResolvedValue([])
    } as unknown as SubmissionLibraryRepository
    const templates = {
      browser: { listTemplates: vi.fn().mockResolvedValue([]) }
    } as unknown as TemplateApplication
    const schemas = { listSchemaIds: vi.fn().mockResolvedValue([]) } as unknown as SchemaRepository

    render(
      <InterfaceApplicationProvider application={interfaces}>
        <SchemaApplicationProvider repository={schemas}>
          <ExamLibraryProvider repository={exams}>
            <SubmissionLibraryProvider repository={submissions}>
              <TemplateApplicationProvider application={templates}>
                <MemoryRouter>
                  <WorkbenchPage />
                </MemoryRouter>
              </TemplateApplicationProvider>
            </SubmissionLibraryProvider>
          </ExamLibraryProvider>
        </SchemaApplicationProvider>
      </InterfaceApplicationProvider>
    )

    const statusBand = screen.getByRole('region', { name: '当前状态' })
    const interfaceCard = within(statusBand).getByText('题型').parentElement
    expect(interfaceCard).not.toBeNull()
    await waitFor(() => expect(within(interfaceCard as HTMLElement).getByText('1')).toBeVisible())

    window.dispatchEvent(new Event(INTERFACE_BUILTINS_CHANGED_EVENT))

    await waitFor(() => expect(within(interfaceCard as HTMLElement).getByText('2')).toBeVisible())
    expect(listPublished).toHaveBeenCalledTimes(2)
  })
})

function maintenanceFor(
  plan: BuiltinUpdatePlan | BuiltinRemovalPlan,
  resolve: BuiltinInterfaceMaintenance['resolve'],
  dismiss = vi.fn()
): BuiltinInterfaceMaintenance {
  const snapshot = [plan]
  return {
    initialize: vi.fn(),
    resolve,
    dismiss,
    subscribe: () => () => undefined,
    getSnapshot: () => snapshot
  }
}
