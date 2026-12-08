import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { TextDecoder } from 'node:util'

export const CONSTRAINT_MANIFEST_PATH = '.ai-engineering/installation/PACKAGE_MANIFEST.md'
export const sha256 = value => createHash('sha256').update(value).digest('hex')

export async function collectConstraintPackage(root, { maxFiles = 128, maxFileBytes = 256 * 1024, maxTotalBytes = 4 * 1024 * 1024 } = {}) {
  const files = new Map(), pending = ['']; let bytes = 0
  while (pending.length) {
    const current = pending.pop(), absolute = join(root, current)
    for (const item of await readdir(absolute, { withFileTypes: true })) {
      const path = current ? `${current}/${item.name}` : item.name
      if (item.isSymbolicLink()) throw new Error(`Constraint package contains a symbolic link: ${path}`)
      if (item.isDirectory()) { pending.push(path); continue }
      if (!item.isFile()) throw new Error(`Constraint package contains an unsupported entry: ${path}`)
      const content = await readFile(join(root, ...path.split('/')))
      if (content.length > maxFileBytes) throw new Error(`Constraint package file exceeds the limit: ${path}`)
      bytes += content.length
      if (files.size + 1 > maxFiles || bytes > maxTotalBytes) throw new Error('Constraint package exceeds the file or byte limit')
      files.set(path, content)
    }
  }
  const manifest = files.get(CONSTRAINT_MANIFEST_PATH)
  if (!manifest) throw new Error('Constraint package integrity manifest is missing')
  const text = new TextDecoder('utf-8', { fatal: true }).decode(manifest), declared = new Map()
  for (const match of text.matchAll(/^\| `([^`]+)` \| `([a-f0-9]{64})` \|$/gmu)) declared.set(match[1], match[2])
  const actualPaths = [...files.keys()].filter(path => path !== CONSTRAINT_MANIFEST_PATH).sort()
  if (declared.size !== actualPaths.length || actualPaths.some(path => !declared.has(path))) throw new Error('Constraint package manifest does not match the file set')
  for (const path of actualPaths) if (sha256(files.get(path)) !== declared.get(path)) throw new Error(`Constraint package hash mismatch: ${path}`)
  return { files, packageDigest: sha256(actualPaths.map(path => `${path}\0${declared.get(path)}`).join('\n')) }
}
