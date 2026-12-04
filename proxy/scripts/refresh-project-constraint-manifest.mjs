import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'

const root = resolve(import.meta.dirname, '..', '..', 'project_files', 'docs', '嵌入式开发', 'V6.0_本地启动包', 'AI-Embedded-Constraints-V6-Runtime-MD')
const manifestPath = join(root, '.ai-engineering', 'installation', 'PACKAGE_MANIFEST.md')
const manifestRelative = '.ai-engineering/installation/PACKAGE_MANIFEST.md'
const sha256 = value => createHash('sha256').update(value).digest('hex')

async function collect(directory) {
  const files = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const target = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await collect(target))
    else if (entry.isFile()) files.push(target)
    else throw new Error(`Unsupported package entry: ${target}`)
  }
  return files
}

const rows = []
for (const path of await collect(root)) {
  const relativePath = relative(root, path).split(sep).join('/')
  if (relativePath === manifestRelative) continue
  rows.push(`| \`${relativePath}\` | \`${sha256(await readFile(path))}\` |`)
}
rows.sort((left, right) => left < right ? -1 : left > right ? 1 : 0)

const existing = await readFile(manifestPath, 'utf8')
const tableStart = existing.search(/^\| (?:相对路径|Path) \| SHA-256 \|$/mu)
if (tableStart < 0) throw new Error('Manifest table header is missing')
const prefix = existing.slice(0, tableStart)
await writeFile(manifestPath, `${prefix}| 相对路径 | SHA-256 |\n|---|---|\n${rows.join('\n')}\n`, 'utf8')
console.log(`Updated ${rows.length} manifest entries.`)
