// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('settings connection spacing', () => {
  it('keeps a settings switch on the title row and lets its help use the full width', () => {
    const styles = readFileSync(`${process.cwd()}/src/panel/styles.css`, 'utf8')
    const toggleRule = styles.match(/\.settings label\.setting-toggle\s*\{([^}]*)\}/)?.[1]
    const copyRule = styles.match(/\.settings label\.setting-toggle > \.setting-toggle-copy\s*\{([^}]*)\}/)?.[1]
    const helpRule = styles.match(/\.settings label\.setting-toggle \.setting-toggle-copy > small\s*\{([^}]*)\}/)?.[1]
    const controlRule = styles.match(/\.setting-toggle-control\s*\{([^}]*)\}/)?.[1]

    expect(toggleRule).toBeDefined()
    expect(toggleRule).toMatch(/(?:^|\n)\s*align-items:\s*start;/)
    expect(copyRule).toBeDefined()
    expect(copyRule).toMatch(/(?:^|\n)\s*display:\s*contents;/)
    expect(helpRule).toBeDefined()
    expect(helpRule).toMatch(/(?:^|\n)\s*grid-column:\s*1 \/ -1;/)
    expect(controlRule).toBeDefined()
    expect(controlRule).toMatch(/(?:^|\n)\s*grid-column:\s*2;/)
    expect(controlRule).toMatch(/(?:^|\n)\s*grid-row:\s*1;/)
  })

  it('insets the reconnect action and stacks its help under the button', () => {
    const styles = readFileSync(`${process.cwd()}/src/panel/styles.css`, 'utf8')
    const reconnectRule = styles.match(/\.settings-reconnect\s*\{([^}]*)\}/)?.[1]
    const helpRule = styles.match(/\.settings-reconnect small\s*\{([^}]*)\}/)?.[1]

    expect(reconnectRule).toBeDefined()
    expect(reconnectRule).toMatch(/(?:^|\n)\s*display:\s*grid;/)
    expect(reconnectRule).toMatch(/(?:^|\n)\s*padding:\s*14px 13px;/)
    expect(reconnectRule).toMatch(/(?:^|\n)\s*border-bottom:\s*1px solid var\(--line\);/)
    expect(helpRule).toBeDefined()
    expect(helpRule).toMatch(/(?:^|\n)\s*width:\s*100%;/)
  })
})
