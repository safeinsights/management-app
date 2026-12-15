import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const APP_DIR = resolve(process.cwd(), 'src/app')

// not-found.tsx is a screen of its own, and Next reads its metadata like a page's.
const SCREEN_FILES = new Set(['page.tsx', 'not-found.tsx'])

const screenFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) return screenFiles(full)
        return SCREEN_FILES.has(entry.name) ? [full] : []
    })

// `generateMetadata` covers the 'use server' pages, which may export nothing but async functions.
// Each match is bounded to its own export, so a `title:` prop elsewhere in the file cannot stand in.
const METADATA_EXPORT = /^export const metadata\b.*$|^export async function generateMetadata\b[\s\S]*?^\}/m
// A step constant's `heading` is typed `string`, so it counts as a title as much as a quoted one does.
const TITLE = /title:\s*(?:'([^']+)'|([A-Z_]+_STEP\.heading)\b)/

const declaredTitle = (file: string): string | undefined => {
    if (!existsSync(file)) return undefined
    const title = readFileSync(file, 'utf8').match(METADATA_EXPORT)?.[0].match(TITLE)
    return title?.[1] ?? title?.[2]
}

// A client page cannot export metadata, so its title sits in a layout beside it.
const titleFor = (page: string) => declaredTitle(page) ?? declaredTitle(join(dirname(page), 'layout.tsx'))

// OTTER-734. RouteAnnouncer speaks the new document title on a client-side navigation and skips the
// root default (OTTER-823), so a page left on the default is silent to a screen reader.
describe('page titles', () => {
    it('gives every route a title of its own', () => {
        const pages = screenFiles(APP_DIR)
        expect(pages.length).toBeGreaterThan(0)

        const untitled = pages.filter((page) => !titleFor(page)).map((page) => relative(APP_DIR, page))

        expect(untitled, `pages with no metadata title: ${untitled.join(', ')}`).toEqual([])
    })
})
