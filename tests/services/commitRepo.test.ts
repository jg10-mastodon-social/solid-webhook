import { describe, it, expect, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CommitRepoError, ensureCommitRepo, ensureTopic } from '../../src/services/commitRepo.js'
import type { SolidFetch } from '../../src/types/index.js'

const execFileAsync = promisify(execFile)

const TOPIC = 'https://pod.example.com/private/repo/.git/commit-message'

const IDENTITY = {
  userName: 'Bot',
  userEmail: 'bot@example.com',
}

type FetchCall = [url: string | URL | Request, init?: RequestInit]

function response(status: number): Response {
  return new Response(null, { status })
}

/**
 * A fetch mock that hands out the queued responses in order. Numbers are
 * treated as bare statuses so tests can stay terse.
 */
function fetchMock(...responses: Array<Response | number>) {
  const queue = responses.map((entry) => (typeof entry === 'number' ? response(entry) : entry))
  const mock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    const next = queue.shift()
    if (next === undefined) {
      throw new Error('unexpected fetch call')
    }
    return next
  })
  return mock
}

function calls(mock: ReturnType<typeof fetchMock>): FetchCall[] {
  return mock.mock.calls as FetchCall[]
}

function methods(mock: ReturnType<typeof fetchMock>): string[] {
  return calls(mock).map(([, init]) => init?.method ?? 'GET')
}

function header(init: RequestInit | undefined, name: string): string | undefined {
  const headers = init?.headers as Record<string, string> | undefined
  if (headers === undefined) {
    return undefined
  }
  const match = Object.keys(headers).find((key) => key.toLowerCase() === name.toLowerCase())
  return match === undefined ? undefined : headers[match]
}

describe('ensureTopic', () => {
  it('does not write an existing topic', async () => {
    const fetch = fetchMock(200)

    await expect(ensureTopic(TOPIC, fetch as SolidFetch)).resolves.toEqual({ created: false })
    expect(calls(fetch)).toHaveLength(1)
    expect(calls(fetch)[0][0]).toBe(TOPIC)
    expect(methods(fetch)).toEqual(['GET'])
  })

  it('creates a missing topic with an empty text/plain body', async () => {
    const fetch = fetchMock(404, 201)

    await expect(ensureTopic(TOPIC, fetch as SolidFetch)).resolves.toEqual({ created: true })
    expect(methods(fetch)).toEqual(['GET', 'PUT'])

    const [, init] = calls(fetch)[1]
    expect(calls(fetch)[1][0]).toBe(TOPIC)
    expect(init?.method).toBe('PUT')
    expect(header(init, 'content-type')).toBe('text/plain')
    expect(init?.body).toBe('')
  })

  it('reports a forbidden topic as an identity problem', async () => {
    const fetch = fetchMock(403)

    const error = await ensureTopic(TOPIC, fetch as SolidFetch).then(
      () => undefined,
      (rejection: unknown) => rejection
    )

    expect(error).toBeInstanceOf(CommitRepoError)
    expect(String(error)).toMatch(/WEBID/)
    expect(String(error)).toMatch(/ACL/)
  })

  it('reports a forbidden topic creation as an identity problem', async () => {
    const fetch = fetchMock(404, 403)

    const error = await ensureTopic(TOPIC, fetch as SolidFetch).then(
      () => undefined,
      (rejection: unknown) => rejection
    )

    expect(error).toBeInstanceOf(CommitRepoError)
    expect(String(error)).toMatch(/WEBID/)
    expect(String(error)).toMatch(/ACL/)
  })

  it('reports an unexpected read status', async () => {
    const fetch = fetchMock(500)

    const error = await ensureTopic(TOPIC, fetch as SolidFetch).then(
      () => undefined,
      (rejection: unknown) => rejection
    )

    expect(error).toBeInstanceOf(CommitRepoError)
    expect(String(error)).toMatch(/500/)
  })

  it('refuses a topic outside a .git container', async () => {
    const fetch = fetchMock(200)
    const topic = 'https://pod.example.com/notes/commit-message.txt'

    const error = await ensureTopic(topic, fetch as SolidFetch).then(
      () => undefined,
      (rejection: unknown) => rejection
    )

    expect(error).toBeInstanceOf(CommitRepoError)
    expect(String(error)).toMatch(/\.git/)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses a non-http topic', async () => {
    const fetch = fetchMock(200)

    await expect(
      ensureTopic('file:///tmp/commit-message.txt', fetch as SolidFetch)
    ).rejects.toBeInstanceOf(CommitRepoError)
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('ensureCommitRepo', () => {
  it('ensureCommitRepo initialises the repo and creates the topic', async () => {
    const base = await mkdtemp(join(tmpdir(), 'commit-repo-unit-'))
    try {
      const gitDir = join(base, 'repo')
      const fetch = fetchMock(404, 201)

      const result = await ensureCommitRepo(gitDir, TOPIC, fetch as SolidFetch, {
        roots: [base],
        ...IDENTITY,
      })

      expect(result).toEqual({ created: true, topicCreated: true })
      const { stdout } = await execFileAsync('git', ['-C', gitDir, 'rev-parse', '--show-toplevel'])
      expect(stdout.trim().length).toBeGreaterThan(0)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it('ensureCommitRepo is idempotent', async () => {
    const base = await mkdtemp(join(tmpdir(), 'commit-repo-unit-'))
    try {
      const gitDir = join(base, 'repo')
      const options = { roots: [base], ...IDENTITY }

      const first = await ensureCommitRepo(gitDir, TOPIC, fetchMock(404, 201) as SolidFetch, options)
      expect(first).toEqual({ created: true, topicCreated: true })

      const second = await ensureCommitRepo(
        gitDir,
        TOPIC,
        fetchMock(200) as SolidFetch,
        options
      )
      expect(second).toEqual({ created: false, topicCreated: false })
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it('a setup failure releases the lock', async () => {
    const base = await mkdtemp(join(tmpdir(), 'commit-repo-unit-'))
    try {
      const gitDir = join(base, 'repo')
      const options = { roots: [base], ...IDENTITY }

      await expect(
        ensureCommitRepo(gitDir, TOPIC, fetchMock(500) as SolidFetch, options)
      ).rejects.toBeInstanceOf(CommitRepoError)

      const second = await ensureCommitRepo(
        gitDir,
        TOPIC,
        fetchMock(404, 201) as SolidFetch,
        options
      )
      expect(second).toEqual({ created: false, topicCreated: true })
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
})
