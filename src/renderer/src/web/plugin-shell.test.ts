import { afterEach, expect, it, vi } from 'vitest'
import { sandboxFrameHeaders, type SandboxFrameMode } from '@shared/artifact-policy'
import { claimFeature, hello } from '@shared/remote/link'
import { PLUGIN_FRAMES_FEATURE } from '@shared/remote/protocol'
import { hasPluginShell } from './plugin-shell'

afterEach(() => vi.unstubAllGlobals())

function serve(answer: () => Promise<Response>): Promise<boolean> {
  const fetched = vi.fn<(address: string) => Promise<Response>>(answer)
  vi.stubGlobal('trustedTypes', {})
  vi.stubGlobal('fetch', fetched)
  return hasPluginShell().finally(() =>
    expect(fetched.mock.calls[0]![0]).toBe('/_kettu/frame-plugin'),
  )
}

it('closes the shell of plugins’ pages alone, which is the strict one otherwise', () => {
  const { 'Connection-Allowlist': allowed, ...rest } = sandboxFrameHeaders('plugin')
  expect(allowed).toBe('()')
  expect(rest).toEqual(sandboxFrameHeaders('strict'))
  for (const mode of ['default', 'strict', 'viewer'] satisfies SandboxFrameMode[]) {
    expect(sandboxFrameHeaders(mode)).not.toHaveProperty('Connection-Allowlist')
  }
})

it('draws plugins’ pages only where the server refuses them every connection', async () => {
  const page = (headers: Record<string, string>, status = 200) =>
    serve(async () => new Response('', { status, headers }))
  expect(await page(sandboxFrameHeaders('plugin'))).toBe(true)
  // An older server answers its own page, or not found; another drops the header it does not know.
  expect(await page({ 'X-Frame-Options': 'DENY' })).toBe(false)
  expect(await page(sandboxFrameHeaders('plugin'), 404)).toBe(false)
  expect(await page(sandboxFrameHeaders('strict'))).toBe(false)
  expect(await page({ ...sandboxFrameHeaders('plugin'), 'Connection-Allowlist': '(*)' })).toBe(
    false,
  )
  expect(await serve(async () => Promise.reject(new TypeError('Failed to fetch')))).toBe(false)
})

it('says so to the host only once that is known', () => {
  const said = () => hello({ kind: 'web', version: '1.0.0', platform: 'macOS' }).features
  expect(said()).not.toContain(PLUGIN_FRAMES_FEATURE)
  claimFeature(PLUGIN_FRAMES_FEATURE)
  expect(said()).toContain(PLUGIN_FRAMES_FEATURE)
})
