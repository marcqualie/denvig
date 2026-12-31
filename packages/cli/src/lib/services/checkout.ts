import {
  detectGitWorktree,
  findDetachedWorktreeRoot,
} from '@denvig/sdk/internal'

/**
 * Where a checkout sits in its project. `worktree` is null for the primary
 * checkout, and for projects that don't use git.
 */
export type Checkout = {
  projectPath: string
  worktree: { path: string; branch: string } | null
}

/**
 * Tell a worktree apart from its project's primary checkout. The branch name
 * isn't enough, as the primary checkout always reports `main`.
 */
export const describeCheckout = (path: string): Checkout => {
  const git = detectGitWorktree(path)
  if (!git || !findDetachedWorktreeRoot(path)) {
    return { projectPath: path, worktree: null }
  }
  return {
    projectPath: git.primaryPath,
    worktree: { path, branch: git.branch },
  }
}
