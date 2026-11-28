import { resolve } from 'path'

/**
 * Tail of the pending work for each repo. A single write produces two
 * notifications, so two handler runs can start at once; git refuses the second
 * with `Unable to create '.git/index.lock': File exists` and its commit is lost.
 * Runs are chained per repository so different repos still commit in parallel.
 */
const repoLocks = new Map<string, Promise<void>>()

export function withRepoLock<T>(gitDir: string, task: () => Promise<T>): Promise<T> {
  const key = resolve(gitDir)
  const previous = repoLocks.get(key) ?? Promise.resolve()
  const result = previous.then(task, task)
  const tail = result.then(
    () => undefined,
    () => undefined
  )
  repoLocks.set(key, tail)
  void tail.then(() => {
    if (repoLocks.get(key) === tail) {
      repoLocks.delete(key)
    }
  })
  return result
}
