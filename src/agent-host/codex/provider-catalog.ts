import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Platform } from '@shared/platform'
import type { AgentId } from '@shared/thread'
import { runProgram } from '../adapter-install'
import type { Env } from '../find-command'
import { samePath } from '../paths'
import { isObject, writeTextAtomic } from '../settings-file'
import { neutralCodexCwd } from './neutral-cwd'

type Model = Record<string, unknown> & { slug: string }
type Program = { program: string; env: Env }
export interface ProviderCatalog {
  file: string
  percent: number
}

async function readCli(cli: Program, args: string[], platform: Platform): Promise<string> {
  const result = await runProgram({
    ...cli,
    args,
    platform,
    cwd: neutralCodexCwd(),
    timeoutMs: 5000,
  })
  if (result.code !== 0 || !result.stdout.trim()) throw new Error('Codex catalog unavailable')
  return result.stdout.trim()
}

function parseModels(text: string): Model[] {
  const data: unknown = JSON.parse(text)
  if (
    !isObject(data) ||
    !Array.isArray(data.models) ||
    !data.models.length ||
    !data.models.every((m): m is Model => isObject(m) && typeof m.slug === 'string' && !!m.slug)
  ) {
    throw new Error('Invalid Codex model catalog')
  }
  return data.models
}

// model_catalog_json replaces the entire catalog. Keep bundled records intact, including
// hidden models, and use a standard Responses model for the CLI's version-specific fields.
function extendModels(bundled: Model[], windows: ReadonlyMap<string, number>): Model[] {
  const known = new Set(bundled.map((m) => m.slug))
  const template =
    bundled.find((m) => m.slug === 'gpt-5.5') ??
    bundled.find((m) => m.visibility === 'list' && m.supported_in_api && !m.use_responses_lite) ??
    bundled[0]
  const models = [...bundled]
  for (const [slug, size] of windows) {
    if (known.has(slug)) continue
    models.push({
      ...template,
      slug,
      display_name: slug,
      description: slug,
      context_window: size,
      max_context_window: size,
      upgrade: null,
      availability_nux: null,
      additional_speed_tiers: [],
      service_tiers: [],
      use_responses_lite: false,
    })
  }
  return models
}

export class CodexProviderCatalogs {
  private readonly bundled = new Map<string, Promise<Model[]>>()

  constructor(
    private readonly folder: string,
    private readonly platform: Platform,
    private readonly resolve: (agentId: AgentId) => Promise<Program | null>,
    private readonly warn: (message: string) => void,
    private readonly read = readCli,
  ) {}

  owns(file: unknown): boolean {
    return (
      typeof file === 'string' &&
      samePath(path.dirname(file), this.folder, this.platform) &&
      /^models-[a-f0-9]{64}\.json$/.test(path.basename(file))
    )
  }

  async prepare(
    agentId: AgentId,
    model: string,
    windows: ReadonlyMap<string, number>,
  ): Promise<ProviderCatalog | null> {
    if (!windows.size) return null
    try {
      const cli = await this.resolve(agentId)
      if (!cli) return null
      const version = await this.read(cli, ['--version'], this.platform)
      const key = JSON.stringify([cli.program, version])
      let pending = this.bundled.get(key)
      if (!pending) {
        pending = this.read(cli, ['debug', 'models', '--bundled'], this.platform)
          .then(parseModels)
          .catch((error: unknown) => {
            this.bundled.delete(key)
            throw error
          })
        this.bundled.set(key, pending)
      }
      const bundled = await pending
      const models = extendModels(bundled, windows)
      if (models.length === bundled.length) return null
      const text = JSON.stringify({ models })
      const hash = createHash('sha256').update(text).digest('hex')
      const file = path.join(this.folder, `models-${hash}.json`)
      // Different threads (even on one provider) can use different bindings concurrently.
      if ((await readFile(file, 'utf8').catch(() => null)) !== text)
        await writeTextAtomic(file, text)
      const percent = models.find((m) => m.slug === model)?.effective_context_window_percent
      return { file, percent: typeof percent === 'number' ? percent : 95 }
    } catch {
      // Older CLIs only understand model_context_window. Never log provider data or CLI output.
      this.warn('Could not prepare the Codex model catalog. Using model_context_window only.')
      return null
    }
  }
}
