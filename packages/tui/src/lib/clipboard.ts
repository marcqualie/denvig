import { spawn } from 'node:child_process'

type Environment = {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
}

/**
 * Whether the machine running this is the one with the user's clipboard. Over
 * SSH only the terminal can reach it.
 */
export const hasLocalPasteboard = ({ platform, env }: Environment): boolean =>
  platform === 'darwin' && !env.SSH_CONNECTION && !env.SSH_TTY

const pbcopy = (text: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn('pbcopy', {
      stdio: ['pipe', 'ignore', 'ignore'],
      // Without a UTF-8 locale pbcopy garbles anything but ASCII.
      env: { ...process.env, LC_CTYPE: 'UTF-8' },
    })
    child.once('error', reject)
    child.once('close', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`pbcopy exited with code ${code}`)),
    )
    child.stdin.once('error', reject)
    child.stdin.end(text)
  })

/**
 * Copy text to the user's clipboard. A local Mac uses `pbcopy`, since its
 * Terminal app doesn't let programs set the clipboard. Everywhere else, and
 * if that fails, `toTerminal` asks the terminal to do it.
 */
export const copyText = async (
  text: string,
  toTerminal: (text: string) => void,
  environment: Environment = process,
): Promise<void> => {
  if (hasLocalPasteboard(environment)) {
    try {
      await pbcopy(text)
      return
    } catch {
      // Fall back to the terminal.
    }
  }
  toTerminal(text)
}
