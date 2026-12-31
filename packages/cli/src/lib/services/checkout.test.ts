import { deepStrictEqual } from 'node:assert'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { describeCheckout } from './checkout.ts'

describe('describeCheckout', () => {
  let root: string
  let primary: string

  const addWorktree = async (name: string, branch: string) => {
    const path = join(root, name)
    const gitDir = join(primary, '.git', 'worktrees', name)
    await mkdir(gitDir, { recursive: true })
    await writeFile(join(gitDir, 'HEAD'), `ref: refs/heads/${branch}\n`)
    await mkdir(path)
    await writeFile(join(path, '.git'), `gitdir: ${gitDir}\n`)
    return path
  }

  before(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'denvig-checkout-')))
    primary = join(root, 'example-project')
    await mkdir(join(primary, '.git'), { recursive: true })
  })

  after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('has no worktree for the primary checkout', () => {
    deepStrictEqual(describeCheckout(primary), {
      projectPath: primary,
      worktree: null,
    })
  })

  it('has no worktree outside git', () => {
    deepStrictEqual(describeCheckout(root), {
      projectPath: root,
      worktree: null,
    })
  })

  it('points a worktree back to the primary checkout', async () => {
    const path = await addWorktree('feature', 'feature/x')
    deepStrictEqual(describeCheckout(path), {
      projectPath: primary,
      worktree: { path, branch: 'feature/x' },
    })
  })

  it('recognises a worktree that has main checked out', async () => {
    const path = await addWorktree('main-copy', 'main')
    deepStrictEqual(describeCheckout(path), {
      projectPath: primary,
      worktree: { path, branch: 'main' },
    })
  })
})
