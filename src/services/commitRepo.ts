import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { withRepoLock } from './repoLock.js'
import type { RepoSetupStatus, SolidFetch } from '../types/index.js'

const execFileAsync = promisify(execFile)

const MAX_BUFFER = 10 * 1024 * 1024
const NOTHING_TO_COMMIT = /nothing to commit|nothing added to commit/i

export class CommitRepoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CommitRepoError'
  }
}

export interface CommitRepoOptions {
  roots?: string[]
  hook?: string
  branch?: string
  commitMessage?: string
  userName?: string
  userEmail?: string
}

export interface EnsureGitRepoResult {
  created: boolean
}

export interface EnsureCommitRepoResult {
  created: boolean
  topicCreated: boolean
}

interface GitResult {
  stdout: string
  stderr: string
}

/**
 * Join the diagnostic text of a failed git command. `execFile` rejects with an
 * error carrying `stdout`, `stderr` and a message that repeats the command.
 */
function commandOutput(error: unknown): string {
  if (error && typeof error === 'object') {
    const { stdout, stderr, message } = error as Record<string, unknown>
    const parts = [stdout, stderr, message].filter(
      (part): part is string => typeof part === 'string' && part.trim().length > 0
    )
    return parts.map((part) => part.trim()).join('\n')
  }
  return String(error)
}

async function git(dir: string, args: string[]): Promise<GitResult> {
  const { stdout, stderr } = await execFileAsync('git', ['-C', dir, ...args], {
    maxBuffer: MAX_BUFFER,
  })
  return { stdout, stderr }
}

async function gitOrThrow(dir: string, args: string[], what: string): Promise<GitResult> {
  try {
    return await git(dir, args)
  } catch (error) {
    throw new CommitRepoError(`${what} failed: ${commandOutput(error)}`)
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function nearestExistingAncestor(path: string): Promise<string> {
  let current = path
  while (!(await exists(current))) {
    const parent = dirname(current)
    if (parent === current) {
      return current
    }
    current = parent
  }
  return current
}

async function tryTopLevel(dir: string): Promise<string | undefined> {
  try {
    const { stdout } = await git(dir, ['rev-parse', '--show-toplevel'])
    const topLevel = stdout.trim()
    return topLevel === '' ? undefined : topLevel
  } catch {
    return undefined
  }
}

async function isIgnoredBy(topLevel: string, target: string): Promise<boolean> {
  try {
    await git(topLevel, ['check-ignore', '-q', target])
    return true
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) {
      return false
    }
    throw new CommitRepoError(
      `Could not test whether ${target} is ignored by ${topLevel}: ${commandOutput(error)}`
    )
  }
}

async function readGitConfig(dir: string, key: string): Promise<string | undefined> {
  try {
    const { stdout } = await git(dir, ['config', key])
    const value = stdout.trim()
    return value === '' ? undefined : value
  } catch {
    return undefined
  }
}

/**
 * Segment-wise containment: `/repos/a` is inside `/repos` but `/repos-other`
 * is not, and `..` cannot be used to climb out of a root.
 */
function isWithin(target: string, root: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/**
 * Use the supplied option when it is present, otherwise the environment
 * variable. An absent or empty value resolves to undefined.
 */
function option(value: string | undefined, env: string | undefined): string | undefined {
  const raw = value !== undefined ? value : env
  return raw === undefined || raw === '' ? undefined : raw
}

function resolveRoots(roots: string[] | undefined): string[] {
  if (roots !== undefined) {
    return roots
  }
  const env = process.env.GIT_REPO_INIT_ROOTS
  if (!env) {
    return []
  }
  return env.split(':').filter((part) => part.length > 0)
}

/**
 * Make `gitDir` a git work-tree, initialising it in place when it is not one.
 *
 * The caller is expected to hold a per-repo lock; this function does not lock.
 */
export async function ensureGitRepo(
  gitDir: string,
  options: CommitRepoOptions = {}
): Promise<EnsureGitRepoResult> {
  const resolved = resolve(gitDir)

  if (!isAbsolute(gitDir)) {
    throw new CommitRepoError(`${gitDir} must be an absolute path`)
  }
  if (resolved === parse(resolved).root) {
    throw new CommitRepoError(`${resolved} cannot be initialised as a git repository`)
  }
  if (resolved === resolve(homedir())) {
    throw new CommitRepoError(`${resolved} cannot be initialised as a git repository`)
  }

  const targetExists = await exists(resolved)
  const probe = targetExists ? resolved : await nearestExistingAncestor(resolved)
  const topLevel = await tryTopLevel(probe)

  if (topLevel !== undefined) {
    const expected = targetExists ? await realpath(resolved) : resolved
    if (topLevel === expected) {
      return { created: false }
    }
    if (!(await isIgnoredBy(topLevel, resolved))) {
      throw new CommitRepoError(
        `${resolved} is inside the existing repository ${topLevel} and is not ignored by it; ` +
          `add it to that repository's .gitignore first`
      )
    }
  }

  const roots = resolveRoots(options.roots).map((root) => resolve(root))
  if (roots.length === 0) {
    throw new CommitRepoError(
      `${resolved} is not a git repository and GIT_REPO_INIT_ROOTS is not set; ` +
        `set it to the directories that may be initialised`
    )
  }
  if (!roots.some((root) => isWithin(resolved, root))) {
    throw new CommitRepoError(
      `${resolved} is not inside any of the configured roots: ${roots.join(', ')}`
    )
  }

  const branch = option(options.branch, process.env.GIT_REPO_INIT_BRANCH) ?? 'master'
  const commitMessage =
    option(options.commitMessage, process.env.GIT_REPO_INIT_COMMIT_MESSAGE) ?? 'Initial snapshot'
  const hook = option(options.hook, process.env.GIT_REPO_INIT_HOOK)
  const userName = option(options.userName, process.env.GIT_REPO_INIT_USER_NAME)
  const userEmail = option(options.userEmail, process.env.GIT_REPO_INIT_USER_EMAIL)

  await mkdir(resolved, { recursive: true })
  await gitOrThrow(resolved, ['init', '-b', branch], `git init in ${resolved}`)

  if (userName !== undefined && userEmail !== undefined) {
    await gitOrThrow(
      resolved,
      ['config', '--local', 'user.name', userName],
      `git config user.name in ${resolved}`
    )
    await gitOrThrow(
      resolved,
      ['config', '--local', 'user.email', userEmail],
      `git config user.email in ${resolved}`
    )
  } else if (userName !== undefined || userEmail !== undefined) {
    throw new CommitRepoError(
      `${resolved} needs both GIT_REPO_INIT_USER_NAME and GIT_REPO_INIT_USER_EMAIL, ` +
        `or neither to use the existing git identity`
    )
  } else {
    const existingName = await readGitConfig(resolved, 'user.name')
    const existingEmail = await readGitConfig(resolved, 'user.email')
    if (existingName === undefined || existingEmail === undefined) {
      throw new CommitRepoError(
        `${resolved} has no git identity; set GIT_REPO_INIT_USER_NAME and GIT_REPO_INIT_USER_EMAIL`
      )
    }
  }

  if (hook !== undefined) {
    let contents: Buffer
    try {
      contents = await readFile(hook)
    } catch {
      throw new CommitRepoError(`Could not read the pre-commit hook at ${hook}`)
    }
    const installed = join(resolved, '.git', 'hooks', 'pre-commit')
    await mkdir(dirname(installed), { recursive: true })
    await writeFile(installed, contents)
    await chmod(installed, 0o755)
  }

  const messageDir = await mkdtemp(join(tmpdir(), 'commit-repo-message-'))
  try {
    const messageFile = join(messageDir, 'message')
    await writeFile(messageFile, commitMessage, 'utf-8')
    await gitOrThrow(resolved, ['add', '--all', '.'], `git add in ${resolved}`)
    try {
      await git(resolved, ['commit', '--allow-empty', '-F', messageFile])
    } catch (error) {
      const output = commandOutput(error)
      if (!NOTHING_TO_COMMIT.test(output)) {
        throw new CommitRepoError(`git commit in ${resolved} failed: ${output}`)
      }
    }
  } finally {
    await rm(messageDir, { recursive: true, force: true })
  }

  return { created: true }
}

/**
 * A commit topic must be a resource inside the `.git/` container on the pod, so
 * that the repository layout and its commit messages live side by side.
 */
function parseTopic(topic: string): URL {
  let url: URL
  try {
    url = new URL(topic)
  } catch {
    throw new CommitRepoError(
      `${topic} is not a valid URL; a commit topic must live under .git/`
    )
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new CommitRepoError(
      `${topic} must use http or https; a commit topic must live under .git/`
    )
  }
  if (!url.pathname.split('/').includes('.git')) {
    throw new CommitRepoError(
      `${topic} has no .git/ container; a commit topic must live under .git/`
    )
  }
  return url
}

/**
 * Make sure the commit topic resource exists, creating it empty when missing.
 *
 * The caller is expected to hold a per-repo lock; this function does not lock.
 */
export async function ensureTopic(
  topic: string,
  fetch: SolidFetch
): Promise<{ created: boolean }> {
  parseTopic(topic)

  const existing = await fetch(topic, { method: 'GET' })
  if (existing.ok) {
    return { created: false }
  }
  if (existing.status !== 404) {
    if (existing.status === 401 || existing.status === 403) {
      throw new CommitRepoError(
        `The webhook identity cannot read the commit topic ${topic} ` +
          `(HTTP ${existing.status}); check WEBID and the pod ACL`
      )
    }
    throw new CommitRepoError(
      `Reading the commit topic ${topic} failed with HTTP ${existing.status}`
    )
  }

  const created = await fetch(topic, {
    method: 'PUT',
    headers: { 'content-type': 'text/plain' },
    body: '',
  })
  if (!created.ok) {
    if (created.status === 401 || created.status === 403) {
      throw new CommitRepoError(
        `The webhook identity cannot create the commit topic ${topic} ` +
          `(HTTP ${created.status}); check WEBID and the pod ACL`
      )
    }
    throw new CommitRepoError(
      `Creating the commit topic ${topic} failed with HTTP ${created.status}`
    )
  }

  return { created: true }
}

/**
 * Replace the status for a topic, or append it when the topic is new, so a
 * retried registration does not accumulate duplicate entries.
 */
export function recordRepoStatus(
  statuses: RepoSetupStatus[],
  entry: { topic: string; gitDir: string; status: 'ready' | 'created' | 'error'; error?: string }
): void {
  const recorded: RepoSetupStatus = { ...entry, at: new Date().toISOString() }
  const index = statuses.findIndex((status) => status.topic === entry.topic)
  if (index === -1) {
    statuses.push(recorded)
  } else {
    statuses[index] = recorded
  }
}

/**
 * Make a CommitHandler registration usable: the work-tree and its commit topic
 * are both prepared under one lock so setup cannot overlap a commit.
 */
export async function ensureCommitRepo(
  gitDir: string,
  topic: string,
  fetch: SolidFetch,
  options: CommitRepoOptions = {}
): Promise<EnsureCommitRepoResult> {
  return withRepoLock(gitDir, async () => {
    const { created } = await ensureGitRepo(gitDir, options)
    const { created: topicCreated } = await ensureTopic(topic, fetch)
    return { created, topicCreated }
  })
}
