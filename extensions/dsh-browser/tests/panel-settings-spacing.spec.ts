// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('settings connection spacing', () => {
  it('keeps the detect button off the divider and aligned with its hint', () => {
    const styles = readFileSync(`${process.cwd()}/src/panel/styles.css`, 'utf8')
    const detectionRule = styles.match(/\.bridge-detection\s*\{([^}]*)\}/)?.[1]
    const actionsRule = styles.match(/\.bridge-detection-actions\s*\{([^}]*)\}/)?.[1]
    const hintRule = styles.match(/\.bridge-detection-actions small\s*\{([^}]*)\}/)?.[1]

    expect(detectionRule).toBeDefined()
    expect(detectionRule).toMatch(/(?:^|\n)\s*padding:\s*13px;/)
    expect(actionsRule).toBeDefined()
    expect(actionsRule).toMatch(/(?:^|\n)\s*align-items:\s*center;/)
    expect(hintRule).toBeDefined()
    expect(hintRule).toMatch(/(?:^|\n)\s*align-items:\s*center;/)
    expect(hintRule).toMatch(/(?:^|\n)\s*min-height:\s*32px;/)
  })

  it('lets the reconnect button fill its row', () => {
    const styles = readFileSync(`${process.cwd()}/src/panel/styles.css`, 'utf8')
    const reconnectRule = styles.match(/\.settings-reconnect\s*\{([^}]*)\}/)?.[1]
    const buttonRule = styles.match(/\.settings-reconnect button\s*\{([^}]*)\}/)?.[1]

    expect(reconnectRule).toBeDefined()
    expect(reconnectRule).toMatch(/(?:^|\n)\s*padding:\s*13px;/)
    expect(buttonRule).toBeDefined()
    expect(buttonRule).toMatch(/(?:^|\n)\s*width:\s*100%;/)
  })
})

describe('settings card alignment', () => {
  it('lines the font-size and seasonal cards up with the settings panels', () => {
    const styles = readFileSync(`${process.cwd()}/src/panel/styles.css`, 'utf8')
    const settingsPanel = styles.match(/\.settings-panel\s*\{([^}]*)\}/)?.[1]
    const textSize = styles.match(/\.text-size-panel\s*\{([^}]*)\}/)?.[1]
    const seasonal = styles.match(/\.seasonal-theme-panel\s*\{([^}]*)\}/)?.[1]

    expect(settingsPanel).toMatch(/(?:^|\n)\s*border-radius:\s*16px;/)
    for (const rule of [textSize, seasonal]) {
      expect(rule).toBeDefined()
      expect(rule).toMatch(/(?:^|\n)\s*margin:\s*[^;]*\b0\b[^;]*;/)
      expect(rule).not.toMatch(/(?:^|\n)\s*margin:[^;]*\b12px\b/)
      expect(rule).toMatch(/(?:^|\n)\s*border-radius:\s*16px;/)
    }
  })
})
