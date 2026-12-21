// The browser projects a Playwright command line selects, the way Playwright matches --project:
// case-insensitive, `*` as a wildcard, and every project when no --project is given.
export function selectedBrowserProjects(argv: readonly string[], browserProjects: readonly string[]): string[] {
    const filters: string[] = []
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg.startsWith('--project=')) filters.push(arg.slice('--project='.length))
        else if (arg === '--project' && i + 1 < argv.length) filters.push(argv[++i])
    }
    if (!filters.length) return [...browserProjects]

    const patterns = filters.map((filter) => new RegExp(`^${filter.split('*').map(escapeRegExp).join('.*')}$`, 'i'))
    return browserProjects.filter((name) => patterns.some((pattern) => pattern.test(name)))
}

const escapeRegExp = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
