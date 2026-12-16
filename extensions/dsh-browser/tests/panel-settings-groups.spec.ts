// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PanelApi } from '../src/panel/api.ts'
import { PANEL_COPY } from '../src/panel/strings.ts'

let panelApi: PanelApi

vi.mock('../src/panel/api.ts', () => ({
  connectPanel: (): PanelApi => panelApi,
}))

import { App } from '../src/panel/App.tsx'
import { setUiLocalePreference } from '../src/i18n.ts'

const copy = PANEL_COPY.zh

describe('settings groups', () => {
  let root: Root

  beforeEach(() => {
    document.body.innerHTML = '<div id="root"></div>'
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    HTMLElement.prototype.scrollTo = vi.fn()
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => {}),
        },
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      },
      windows: { getCurrent: vi.fn(async () => ({ id: 1 })) },
      runtime: {
        getManifest: () => ({ version: '0.1.9' }),
        getURL: (path: string) => `chrome-extension://test/${path}`,
      },
    })
    const unsubscribe = (): void => {}
    panelApi = {
      rpc: async <T = unknown>(): Promise<T> => ({ events: [] }) as T,
      respond: vi.fn(async () => undefined),
      onStatus: vi.fn(() => unsubscribe),
      onEvent: vi.fn(() => unsubscribe),
      onApprovalRequest: vi.fn(() => unsubscribe),
      onApprovalResolved: vi.fn(() => unsubscribe),
      onTabAffinity: vi.fn(() => unsubscribe),
      onSelection: vi.fn(() => unsubscribe),
      onSessionResumeHint: vi.fn(() => unsubscribe),
      respondToApproval: vi.fn(async () => {}),
      resolveTabAffinity: vi.fn(async () => {}),
      rebindTabAffinity: vi.fn(async () => {}),
      returnToControlledTab: vi.fn(async () => {}),
      clearSelection: vi.fn(async () => {}),
      registerWindow: vi.fn(async () => {}),
      setActiveSession: vi.fn(async () => {}),
      updateSettings: vi.fn(async () => {}),
      onDevToolsStatus: vi.fn(() => unsubscribe),
      detachDevTools: vi.fn(async () => undefined),
      requestStatus: vi.fn(async () => {}),
      probeAutomationSignals: vi.fn(async () => null),
      startDiscovery: vi.fn(async () => []),
      cancelDiscovery: vi.fn(async () => {}),
      onDiscoveryProgress: vi.fn(() => unsubscribe),
    }
    setUiLocalePreference('zh')
    root = createRoot(document.querySelector('#root')!)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    setUiLocalePreference('auto')
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('gives crowded settings cells a large title and lets each one collapse', async () => {
    await act(async () => { root.render(createElement(App)) })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('.settings-trigger')!.click()
    })

    const groups = [...document.querySelectorAll<HTMLDetailsElement>('details.settings-group')]
    expect(groups.map((group) => group.querySelector('.settings-group-title')?.textContent)).toEqual([
      copy.settings.connectionSection,
      copy.settings.browserSection,
      copy.settings.relaySection,
      copy.settings.trustedOrigins,
    ])

    for (const group of groups) {
      expect(group.open).toBe(true)
      expect(group.querySelector('.settings-group-title')).not.toBeNull()
    }

    const styles = await import('node:fs').then((fs) => fs.readFileSync(`${process.cwd()}/src/panel/styles.css`, 'utf8'))
    const titleRule = styles.match(/\.settings-group-title\s*\{([^}]*)\}/)?.[1]
    expect(titleRule).toMatch(/(?:^|\n)\s*font-size:\s*calc\(16px \* var\(--ui-scale\)\);/)

    const browser = groups[1]!
    expect([...browser.querySelectorAll('.setting-toggle-copy strong')].map((node) => node.textContent)).toEqual([
      copy.settings.unrestrictedBrowserAccess,
      copy.settings.allowDevTools,
      copy.settings.screenshotEnhancement,
      copy.settings.automationSignalsProbe,
      copy.settings.approvalNotifications,
      copy.settings.autoResumeSession,
      copy.settings.askOnTabSwitch,
      copy.settings.keepBrowserInBackground,
      copy.settings.stealthMode,
      copy.settings.writeObservationAttribute,
    ])

    const connection = groups[0]!
    const bridge = connection.querySelector('input')
    expect(bridge).not.toBeNull()
    await act(async () => { connection.querySelector('summary')!.click() })
    expect(connection.open).toBe(false)
    expect(connection.querySelector('.settings-group-title')?.textContent).toBe(copy.settings.connectionSection)

    await act(async () => { connection.querySelector('summary')!.click() })
    expect(connection.open).toBe(true)
    expect(connection.contains(bridge)).toBe(true)
  })
})
