import { spawn } from 'node:child_process'

/**
 * Open a URL in the system browser: `open` on macOS, `xdg-open` elsewhere.
 * Resolves once the opener has launched, without waiting for the browser.
 */
export const openUrl = (url: string): Promise<void> => {
  if (!/^https?:\/\//.test(url)) {
    return Promise.reject(new Error(`Refusing to open non-web URL: ${url}`))
  }
  const command = process.platform === 'darwin' ? 'open' : 'xdg-open'
  return new Promise((resolve, reject) => {
    const child = spawn(command, [url], { stdio: 'ignore', detached: true })
    child.once('error', (error) =>
      reject(new Error(`Could not run ${command}: ${error.message}`)),
    )
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}
