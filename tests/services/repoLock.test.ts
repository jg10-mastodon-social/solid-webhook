import { describe, it, expect } from 'vitest'
import { withRepoLock } from '../../src/services/repoLock.js'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
  }
}

describe('withRepoLock', () => {
  it('serialises tasks for the same repository', async () => {
    const gate = deferred()
    const events: string[] = []

    const first = withRepoLock('/repos/a', async () => {
      events.push('a:start')
      await gate.promise
      events.push('a:end')
    })
    const second = withRepoLock('/repos/a', async () => {
      events.push('b:start')
      events.push('b:end')
    })

    await flushMicrotasks()
    expect(events).toEqual(['a:start'])

    gate.resolve()
    await Promise.all([first, second])

    expect(events).toEqual(['a:start', 'a:end', 'b:start', 'b:end'])
  })

  it('treats a trailing slash as the same repository', async () => {
    const gate = deferred()
    const events: string[] = []
    let inner: Promise<void> | undefined

    const outer = withRepoLock('/repos/a', async () => {
      events.push('outer:start')
      inner = withRepoLock('/repos/a/', async () => {
        events.push('inner:start')
      })
      await gate.promise
      events.push('outer:end')
    })

    await flushMicrotasks()
    expect(events).toEqual(['outer:start'])

    gate.resolve()
    await Promise.all([outer, inner])

    expect(events).toEqual(['outer:start', 'outer:end', 'inner:start'])
  })

  it('runs different repositories concurrently', async () => {
    const gate = deferred()
    const events: string[] = []
    let secondSettled = false

    const first = withRepoLock('/repos/a', async () => {
      events.push('a:start')
      await gate.promise
      events.push('a:end')
    })
    const second = withRepoLock('/repos/b', async () => {
      events.push('b:start')
    }).then(() => {
      secondSettled = true
    })

    await flushMicrotasks()
    expect(events).toEqual(['a:start', 'b:start'])
    expect(secondSettled).toBe(true)

    gate.resolve()
    await Promise.all([first, second])

    expect(events).toEqual(['a:start', 'b:start', 'a:end'])
  })

  it('releases the lock after a rejected task', async () => {
    let secondRan = false

    const first = withRepoLock('/repos/a', async () => {
      throw new Error('boom')
    })
    const second = withRepoLock('/repos/a', async () => {
      secondRan = true
    })

    await expect(first).rejects.toThrow('boom')
    await expect(second).resolves.toBeUndefined()

    expect(secondRan).toBe(true)
  })
})
