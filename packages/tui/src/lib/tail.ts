import { open } from 'node:fs/promises'

const CHUNK_SIZE = 64 * 1024

/**
 * Matches ANSI escape sequences (colours, cursor movement, OSC links) so log
 * output written for a terminal doesn't draw stray characters in the TUI.
 */
const ANSI_PATTERN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal escapes is the point
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
const CONTROL_PATTERN = /[\u0000-\u0008\u000b-\u001f\u007f]/g

/**
 * Make a log line safe to draw: strip escape sequences and control characters,
 * expand tabs and keep only the text after the last carriage return (progress
 * bars redraw a line in place).
 */
export const sanitizeLogLine = (line: string): string => {
  const withoutAnsi = line.replace(ANSI_PATTERN, '')
  const lastReturn = withoutAnsi.lastIndexOf('\r', withoutAnsi.length - 2)
  const visible =
    lastReturn >= 0 ? withoutAnsi.slice(lastReturn + 1) : withoutAnsi
  return visible.replace(/\t/g, '  ').replace(CONTROL_PATTERN, '')
}

/**
 * Read the last `lines` lines of a file without loading all of it. Returns an
 * empty list when the file doesn't exist yet.
 */
export const tailFile = async (
  path: string,
  lines: number,
): Promise<string[]> => {
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(path, 'r')
  } catch {
    return []
  }

  try {
    const { size } = await handle.stat()
    let position = size
    let bytes = Buffer.alloc(0)
    let newlines = 0
    while (position > 0 && newlines <= lines) {
      const length = Math.min(CHUNK_SIZE, position)
      position -= length
      const chunk = Buffer.alloc(length)
      await handle.read(chunk, 0, length, position)
      for (const byte of chunk) if (byte === 0x0a) newlines++
      bytes = Buffer.concat([chunk, bytes])
    }
    const all = bytes.toString('utf-8').split('\n')
    if (all.at(-1) === '') all.pop()
    // A read that stopped mid-file may start halfway through a line.
    if (position > 0) all.shift()
    return all.slice(-lines).map(sanitizeLogLine)
  } finally {
    await handle.close()
  }
}
