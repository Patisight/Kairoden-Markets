import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import zhCN from '../src/renderer/src/i18n/zh-CN'
import enUS from '../src/renderer/src/i18n/en-US'

const ROOT = path.resolve(import.meta.dirname, '..')

describe('bilingual separation and brand naming', () => {
  it('uses distinct Chinese and English brand names', () => {
    expect(zhCN['brand.name']).toBe('泊见投研')
    expect(zhCN['brand.company']).toBe('泊见科技')
    expect(enUS['brand.name']).toBe('Kairoden Markets')
    expect(enUS['brand.company']).toBe('Patisight')
  })

  it('keeps zh-CN and en-US dictionary keys strictly in parity with non-empty values', () => {
    const zhKeys = Object.keys(zhCN).sort()
    const enKeys = Object.keys(enUS).sort()
    expect(enKeys).toEqual(zhKeys)
    for (const k of zhKeys as Array<keyof typeof zhCN>) {
      expect(zhCN[k].trim().length, `empty zh-CN value for ${k}`).toBeGreaterThan(0)
      expect(enUS[k].trim().length, `empty en-US value for ${k}`).toBeGreaterThan(0)
    }
  })

  it('pairs every root Markdown document with a dedicated .en.md file', () => {
    const rootFiles = fs
      .readdirSync(ROOT)
      .filter((f) => f.endsWith('.md') && !f.endsWith('.en.md'))
    expect(rootFiles.length).toBeGreaterThanOrEqual(5)
    for (const f of rootFiles) {
      const en = f.replace(/\.md$/, '.en.md')
      expect(fs.existsSync(path.join(ROOT, en)), `missing ${en}`).toBe(true)
    }
  })
})
