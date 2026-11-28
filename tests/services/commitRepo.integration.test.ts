import { describe, it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath, stat } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { CommitRepoError, ensureGitRepo } from '../../src/services/commitRepo.js'

const execFileAsync = promisify(execFile)

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args])
  return stdout.trim()
}

interface Fixture {
  base: string
  cleanup: () => Promise<void>
}

async function fixture(): Promise<Fixture> {
  const base = await mkdtemp(join(tmpdir(), 'commit-repo-test-'))
  return {
    base,
    cleanup: () => rm(base, { recursive: true, force: true }),
  }
}

const IDENTITY = {
  userName: 'Snapshot Bot',
  userEmail: 'snapshot@example.com',
}

describe('ensureGitRepo', () => {
  it('initialises a missing directory', async () => {
    const { base, cleanup } = await fixture()
    try {
      const target = join(base, 'missing')

      const result = await ensureGitRepo(target, {
        roots: [base],
        commitMessage: 'Initial snapshot',
        ...IDENTITY,
      })

      expect(result).toEqual({ created: true })
      const topLevel = await git(target, ['rev-parse', '--show-toplevel'])
      expect(topLevel).toBe(await realpath(target))
      expect(await git(target, ['log', '-1', '--pretty=%s'])).toBe('Initial snapshot')
      expect(await git(target, ['status', '--porcelain'])).toBe('')
      expect(await git(target, ['config', '--local', 'user.name'])).toBe(IDENTITY.userName)
      expect(await git(target, ['config', '--local', 'user.email'])).toBe(IDENTITY.userEmail)
    } finally {
      await cleanup()
    }
  })

  it('initialises an existing directory that already has a file', async () => {
    const { base, cleanup } = await fixture()
    try {
      const target = join(base, 'existing')
      await mkdir(target)
      await writeFile(join(target, 'hello.txt'), 'hello\n', 'utf-8')

      const result = await ensureGitRepo(target, {
        roots: [base],
        commitMessage: 'Initial snapshot',
        ...IDENTITY,
      })

      expect(result).toEqual({ created: true })
      const tracked = await git(target, ['ls-tree', '-r', '--name-only', 'HEAD'])
      expect(tracked.split('\n')).toContain('hello.txt')
      expect(await git(target, ['status', '--porcelain'])).toBe('')
    } finally {
      await cleanup()
    }
  })

  it('is idempotent', async () => {
    const { base, cleanup } = await fixture()
    try {
      const target = join(base, 'idempotent')
      const options = { roots: [base], ...IDENTITY }

      expect(await ensureGitRepo(target, options)).toEqual({ created: true })
      const headBefore = await git(target, ['rev-parse', 'HEAD'])

      await git(target, ['config', '--local', 'user.name', 'Local Override'])

      expect(await ensureGitRepo(target, options)).toEqual({ created: false })
      expect(await git(target, ['rev-parse', 'HEAD'])).toBe(headBefore)
      expect(await git(target, ['config', '--local', 'user.name'])).toBe('Local Override')
    } finally {
      await cleanup()
    }
  })

  it('leaves an existing repo outside the roots alone', async () => {
    const { base, cleanup } = await fixture()
    try {
      const target = join(base, 'unrelated')
      await mkdir(target)
      await git(target, ['init', '-b', 'master'])
      await writeFile(join(target, 'file.txt'), 'content\n', 'utf-8')
      await git(target, ['add', '--all', '.'])
      await git(target, [
        '-c',
        'user.name=Other',
        '-c',
        'user.email=other@example.com',
        'commit',
        '-m',
        'existing',
      ])
      const headBefore = await git(target, ['rev-parse', 'HEAD'])

      const result = await ensureGitRepo(target, {
        roots: [join(base, 'some-other-root')],
        ...IDENTITY,
      })

      expect(result).toEqual({ created: false })
      expect(await git(target, ['rev-parse', 'HEAD'])).toBe(headBefore)
    } finally {
      await cleanup()
    }
  })

  it('refuses a target enclosed by a repo that does not ignore it', async () => {
    const { base, cleanup } = await fixture()
    try {
      const parent = join(base, 'parent')
      await mkdir(parent)
      await git(parent, ['init', '-b', 'master'])
      const child = join(parent, 'child')
      await mkdir(child)

      await expect(
        ensureGitRepo(child, { roots: [parent], ...IDENTITY })
      ).rejects.toThrow(/gitignore/)
      await expect(
        ensureGitRepo(child, { roots: [parent], ...IDENTITY })
      ).rejects.toBeInstanceOf(CommitRepoError)
    } finally {
      await cleanup()
    }
  })

  it('initialises a target enclosed by a repo that ignores it', async () => {
    const { base, cleanup } = await fixture()
    try {
      const parent = join(base, 'parent')
      await mkdir(parent)
      await git(parent, ['init', '-b', 'master'])
      await writeFile(join(parent, '.gitignore'), 'child/\n', 'utf-8')
      await git(parent, ['add', '.gitignore'])
      await git(parent, [
        '-c',
        'user.name=Other',
        '-c',
        'user.email=other@example.com',
        'commit',
        '-m',
        'ignore child',
      ])

      const child = join(parent, 'child')
      await mkdir(child)

      const result = await ensureGitRepo(child, {
        roots: [base],
        commitMessage: 'Initial snapshot',
        ...IDENTITY,
      })

      expect(result).toEqual({ created: true })
      expect(await git(child, ['rev-parse', '--show-toplevel'])).toBe(await realpath(child))
      const parentStatus = await git(parent, ['status', '--porcelain'])
      expect(parentStatus).not.toContain('child')
    } finally {
      await cleanup()
    }
  })

  it('rejects a relative path', async () => {
    const { base, cleanup } = await fixture()
    try {
      await expect(
        ensureGitRepo('relative/repo', { roots: [base], ...IDENTITY })
      ).rejects.toThrow(/absolute/)
      await expect(
        ensureGitRepo('relative/repo', { roots: [base], ...IDENTITY })
      ).rejects.toBeInstanceOf(CommitRepoError)
    } finally {
      await cleanup()
    }
  })

  it('rejects / and the home directory', async () => {
    const { base, cleanup } = await fixture()
    try {
      await expect(ensureGitRepo('/', { roots: [base] })).rejects.toBeInstanceOf(CommitRepoError)
      await expect(ensureGitRepo(homedir(), { roots: [base] })).rejects.toBeInstanceOf(
        CommitRepoError
      )
    } finally {
      await cleanup()
    }
  })

  it('rejects when roots is an empty array', async () => {
    const { base, cleanup } = await fixture()
    try {
      const target = join(base, 'no-roots')
      await expect(ensureGitRepo(target, { roots: [], ...IDENTITY })).rejects.toThrow(
        /GIT_REPO_INIT_ROOTS/
      )
      await expect(ensureGitRepo(target, { roots: [], ...IDENTITY })).rejects.toBeInstanceOf(
        CommitRepoError
      )
    } finally {
      await cleanup()
    }
  })

  it('rejects when the path is outside the roots', async () => {
    const { base, cleanup } = await fixture()
    try {
      const allowed = join(base, 'allowed')
      const target = join(base, 'outside')
      await mkdir(allowed)

      await expect(ensureGitRepo(target, { roots: [allowed], ...IDENTITY })).rejects.toThrow(
        target
      )
      await expect(ensureGitRepo(target, { roots: [allowed], ...IDENTITY })).rejects.toThrow(
        allowed
      )
    } finally {
      await cleanup()
    }
  })

  it('copies the hook and makes it executable', async () => {
    const { base, cleanup } = await fixture()
    try {
      const target = join(base, 'hooked')
      const hookSource = join(base, 'pre-commit-src')
      const hookBody = '#!/bin/sh\necho "pre-commit hook ran" >&2\nexit 0\n'
      await writeFile(hookSource, hookBody, { encoding: 'utf-8', mode: 0o644 })

      const result = await ensureGitRepo(target, {
        roots: [base],
        hook: hookSource,
        commitMessage: 'Initial snapshot',
        ...IDENTITY,
      })

      expect(result).toEqual({ created: true })
      const installed = join(target, '.git', 'hooks', 'pre-commit')
      expect(await readFile(installed, 'utf-8')).toBe(hookBody)
      expect((await stat(installed)).mode & 0o777).toBe(0o755)
      expect(await git(target, ['log', '-1', '--pretty=%s'])).toBe('Initial snapshot')

      await writeFile(join(target, 'later.txt'), 'later\n', 'utf-8')
      await git(target, ['add', '--all', '.'])
      await git(target, ['commit', '-m', 'later'])
      expect(await git(target, ['status', '--porcelain'])).toBe('')
      expect(await git(target, ['log', '-1', '--pretty=%s'])).toBe('later')
    } finally {
      await cleanup()
    }
  })

  it('rejects a hook path that does not exist', async () => {
    const { base, cleanup } = await fixture()
    try {
      const target = join(base, 'bad-hook')
      const missingHook = join(base, 'no-such-hook')

      await expect(
        ensureGitRepo(target, { roots: [base], hook: missingHook, ...IDENTITY })
      ).rejects.toThrow(missingHook)
      await expect(
        ensureGitRepo(join(base, 'bad-hook-2'), {
          roots: [base],
          hook: missingHook,
          ...IDENTITY,
        })
      ).rejects.toBeInstanceOf(CommitRepoError)
    } finally {
      await cleanup()
    }
  })

  it('rejects when no identity can be resolved', async () => {
    const { base, cleanup } = await fixture()
    const previousHome = process.env.HOME
    const previousGlobal = process.env.GIT_CONFIG_GLOBAL
    const previousSystem = process.env.GIT_CONFIG_SYSTEM
    const emptyHome = join(base, 'empty-home')
    try {
      await mkdir(emptyHome)
      process.env.HOME = emptyHome
      process.env.GIT_CONFIG_GLOBAL = join(base, 'missing-gitconfig')
      process.env.GIT_CONFIG_SYSTEM = join(base, 'missing-system-gitconfig')

      const target = join(base, 'no-identity')
      const error = await ensureGitRepo(target, { roots: [base] }).then(
        () => undefined,
        (rejection: unknown) => rejection
      )

      expect(error).toBeInstanceOf(CommitRepoError)
      expect(String(error)).toMatch(/GIT_REPO_INIT_USER_NAME/)
      expect(String(error)).toMatch(/GIT_REPO_INIT_USER_EMAIL/)
    } finally {
      if (previousHome === undefined) delete process.env.HOME
      else process.env.HOME = previousHome
      if (previousGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = previousGlobal
      if (previousSystem === undefined) delete process.env.GIT_CONFIG_SYSTEM
      else process.env.GIT_CONFIG_SYSTEM = previousSystem
      await cleanup()
    }
  })

  it('resolves roots and defaults from the environment only when options are absent', async () => {
    const { base, cleanup } = await fixture()
    const previousRoots = process.env.GIT_REPO_INIT_ROOTS
    try {
      process.env.GIT_REPO_INIT_ROOTS = base
      const target = join(base, 'env-roots')

      expect(await ensureGitRepo(target, IDENTITY)).toEqual({ created: true })
      expect(await git(target, ['rev-parse', '--show-toplevel'])).toBe(resolve(target))
    } finally {
      if (previousRoots === undefined) delete process.env.GIT_REPO_INIT_ROOTS
      else process.env.GIT_REPO_INIT_ROOTS = previousRoots
      await cleanup()
    }
  })
})
