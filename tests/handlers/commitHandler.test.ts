import { describe, it, expect, vi, beforeEach } from 'vitest'
import { handleCommitHandler } from '../../src/handlers/commitHandler.js'

const { mockExec } = vi.hoisted(() => {
  return {
    mockExec: vi.fn().mockResolvedValue({ stdout: '', stderr: '' }),
  }
})

vi.mock('child_process', () => ({
  exec: mockExec,
}))

vi.mock('util', () => ({
  promisify: (fn: any) => fn,
}))

describe('CommitHandler', () => {
  beforeEach(() => {
    mockExec.mockClear().mockResolvedValue({ stdout: '', stderr: '' })
  })

  const createMockFetch = (body: string) => {
    return vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: vi.fn().mockResolvedValue(body),
    }) as unknown as (url: string | URL | Request, init?: RequestInit) => Promise<Response>
  }

  describe('handleCommitHandler', () => {
    it('should fetch commit message from event.topic', async () => {
      const mockFetch = createMockFetch('Initial commit')

      await handleCommitHandler(
        {
          type: 'Add',
          topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
          object: '',
          raw: {},
        },
        mockFetch,
        { gitDir: '/repos/myrepo' }
      )

      expect(mockFetch).toHaveBeenCalledWith('https://pod.example.com/.git/COMMIT_EDITMSG')
    })

    it('should return true for Remove events without fetching', async () => {
      const mockFetch = createMockFetch('Initial commit')

      const result = await handleCommitHandler(
        {
          type: 'Remove',
          topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
          object: '',
          raw: {},
        },
        mockFetch,
        { gitDir: '/repos/myrepo' }
      )

      expect(result).toBe(true)
      expect(mockFetch).not.toHaveBeenCalled()
    })

    it('should return false when no gitDir is provided', async () => {
      const mockFetch = createMockFetch('Initial commit')

      const result = await handleCommitHandler(
        {
          type: 'Add',
          topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
          object: '',
          raw: {},
        },
        mockFetch,
        {}
      )

      expect(result).toBe(false)
      expect(mockFetch).not.toHaveBeenCalled()
    })

    it('should execute git add and git commit commands', async () => {
      const mockFetch = createMockFetch('Initial commit')

      const result = await handleCommitHandler(
        {
          type: 'Add',
          topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
          object: '',
          raw: {},
        },
        mockFetch,
        { gitDir: '/repos/myrepo' }
      )

      expect(result).toBe(true)
      expect(mockExec).toHaveBeenCalledTimes(2)
      expect(mockExec).toHaveBeenCalledWith('git -C "/repos/myrepo" add --all .')
    })

    it('does not repack when gitPack is false', async () => {
      const mockFetch = createMockFetch('Initial commit')

      const result = await handleCommitHandler(
        {
          type: 'Add',
          topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
          object: '',
          raw: {},
        },
        mockFetch,
        { gitDir: '/repos/myrepo', gitPack: false }
      )

      expect(result).toBe(true)
      expect(mockExec).toHaveBeenCalledTimes(2)
      expect(mockExec).not.toHaveBeenCalledWith('git -C "/repos/myrepo" repack -ad')
    })

    it('runs git repack after a successful commit when gitPack is true', async () => {
      const mockFetch = createMockFetch('Initial commit')

      const result = await handleCommitHandler(
        {
          type: 'Add',
          topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
          object: '',
          raw: {},
        },
        mockFetch,
        { gitDir: '/repos/myrepo', gitPack: true }
      )

      expect(result).toBe(true)
      expect(mockExec).toHaveBeenCalledTimes(3)
      expect(mockExec).toHaveBeenNthCalledWith(1, 'git -C "/repos/myrepo" add --all .')
      expect(mockExec).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('git -C "/repos/myrepo" commit -F "')
      )
      expect(mockExec).toHaveBeenNthCalledWith(3, 'git -C "/repos/myrepo" repack -ad')
    })

    it('does not repack when there is nothing to commit', async () => {
      mockExec
        .mockResolvedValueOnce({ stdout: '', stderr: '' })
        .mockRejectedValueOnce(new Error('nothing to commit, working tree clean'))
      const mockFetch = createMockFetch('Initial commit')

      const result = await handleCommitHandler(
        {
          type: 'Add',
          topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
          object: '',
          raw: {},
        },
        mockFetch,
        { gitDir: '/repos/myrepo', gitPack: true }
      )

      expect(result).toBe(true)
      expect(mockExec).toHaveBeenCalledTimes(2)
      expect(mockExec).not.toHaveBeenCalledWith('git -C "/repos/myrepo" repack -ad')
    })

    it('does not repack when the commit message is empty even with gitPack true', async () => {
      const mockFetch = createMockFetch('   \n')

      const result = await handleCommitHandler(
        {
          type: 'Add',
          topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
          object: '',
          raw: {},
        },
        mockFetch,
        { gitDir: '/repos/myrepo', gitPack: true }
      )

      expect(result).toBe(true)
      expect(mockExec).not.toHaveBeenCalled()
    })

    it('does not repack when git commit fails', async () => {
      mockExec
        .mockResolvedValueOnce({ stdout: '', stderr: '' })
        .mockRejectedValueOnce(new Error('Git commit failed'))
      const mockFetch = createMockFetch('Initial commit')

      const result = await handleCommitHandler(
        {
          type: 'Add',
          topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
          object: '',
          raw: {},
        },
        mockFetch,
        { gitDir: '/repos/myrepo', gitPack: true }
      )

      expect(result).toBe(false)
      expect(mockExec).toHaveBeenCalledTimes(2)
      expect(mockExec).not.toHaveBeenCalledWith('git -C "/repos/myrepo" repack -ad')
    })

    it('returns false and logs when repack fails after a successful commit', async () => {
      mockExec.mockImplementation(async (command: string) => {
        if (command.includes(' repack ')) {
          throw new Error('fatal: repack failed')
        }
        return { stdout: '', stderr: '' }
      })
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const mockFetch = createMockFetch('Initial commit')

      try {
        const result = await handleCommitHandler(
          {
            type: 'Add',
            topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
            object: '',
            raw: {},
          },
          mockFetch,
          { gitDir: '/repos/myrepo', gitPack: true }
        )

        expect(result).toBe(false)
        expect(mockExec).toHaveBeenCalledTimes(3)
        expect(mockExec).toHaveBeenNthCalledWith(3, 'git -C "/repos/myrepo" repack -ad')
        expect(consoleErrorSpy).toHaveBeenCalledWith(
          expect.stringContaining('[CommitHandler]')
        )
        expect(consoleErrorSpy).toHaveBeenCalledWith(
          expect.stringMatching(/repack/i)
        )
      } finally {
        consoleErrorSpy.mockRestore()
      }
    })

    it('does not repack on Remove events even when gitPack is true', async () => {
      const mockFetch = createMockFetch('Initial commit')

      const result = await handleCommitHandler(
        {
          type: 'Remove',
          topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
          object: '',
          raw: {},
        },
        mockFetch,
        { gitDir: '/repos/myrepo', gitPack: true }
      )

      expect(result).toBe(true)
      expect(mockFetch).not.toHaveBeenCalled()
      expect(mockExec).not.toHaveBeenCalled()
    })

    it('does not repack when gitDir is missing even when gitPack is true', async () => {
      const mockFetch = createMockFetch('Initial commit')

      const result = await handleCommitHandler(
        {
          type: 'Add',
          topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
          object: '',
          raw: {},
        },
        mockFetch,
        { gitPack: true }
      )

      expect(result).toBe(false)
      expect(mockFetch).not.toHaveBeenCalled()
      expect(mockExec).not.toHaveBeenCalled()
    })

    it('should retry git when another process holds the index lock', async () => {
      const lockError = new Error(
        "Command failed: git -C \"/repos/myrepo\" add --all .\nfatal: Unable to create '/repos/myrepo/.git/index.lock': File exists."
      )
      mockExec.mockRejectedValueOnce(lockError)

      const mockFetch = createMockFetch('Initial commit')

      const result = await handleCommitHandler(
        {
          type: 'Add',
          topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
          object: '',
          raw: {},
        },
        mockFetch,
        { gitDir: '/repos/myrepo' }
      )

      expect(result).toBe(true)
      expect(mockExec).toHaveBeenCalledTimes(3)
      expect(mockExec).toHaveBeenNthCalledWith(1, 'git -C "/repos/myrepo" add --all .')
      expect(mockExec).toHaveBeenNthCalledWith(2, 'git -C "/repos/myrepo" add --all .')
    })

    it('should return false when git commit fails', async () => {
      mockExec.mockRejectedValueOnce(new Error('Git failed'))

      const mockFetch = createMockFetch('Initial commit')

      const result = await handleCommitHandler(
        {
          type: 'Add',
          topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
          object: '',
          raw: {},
        },
        mockFetch,
        { gitDir: '/repos/myrepo' }
      )

      expect(result).toBe(false)
    })

    it('treats an empty commit message as nothing to commit', async () => {
      const mockFetch = createMockFetch('')

      const result = await handleCommitHandler(
        {
          type: 'Add',
          topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
          object: '',
          raw: {},
        },
        mockFetch,
        { gitDir: '/repos/myrepo' }
      )

      expect(result).toBe(true)
      expect(mockExec).not.toHaveBeenCalled()
    })

    it('treats a whitespace-only commit message as nothing to commit', async () => {
      const mockFetch = createMockFetch('   \n')

      const result = await handleCommitHandler(
        {
          type: 'Add',
          topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
          object: '',
          raw: {},
        },
        mockFetch,
        { gitDir: '/repos/myrepo' }
      )

      expect(result).toBe(true)
      expect(mockExec).not.toHaveBeenCalled()
    })

    it('uses a distinct message file for concurrent repositories', async () => {
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1700000000000)
      try {
        const mockFetch = createMockFetch('c')

        await Promise.all([
          handleCommitHandler(
            {
              type: 'Add',
              topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
              object: '',
              raw: {},
            },
            mockFetch,
            { gitDir: '/repos/a' }
          ),
          handleCommitHandler(
            {
              type: 'Add',
              topic: 'https://pod.example.com/.git/COMMIT_EDITMSG',
              object: '',
              raw: {},
            },
            mockFetch,
            { gitDir: '/repos/b' }
          ),
        ])

        const messagePaths = mockExec.mock.calls
          .map((call) => String(call[0]).match(/commit -F "([^"]+)"/))
          .filter((match): match is RegExpMatchArray => match !== null)
          .map((match) => match[1])

        expect(new Set(messagePaths).size).toBe(2)
      } finally {
        nowSpy.mockRestore()
      }
    })
  })
})