const GITHUB_API = 'https://api.github.com'
const PRODUCTION_HEALTH_URL = 'https://app.safeinsights.org/api/health'
const REQUEST_TIMEOUT_MS = 30_000
const SHA = /^[0-9a-f]{7,40}$/

export type ReleaseTag = 'release/stable' | 'release/candidate'

function releaseSha(body: string): string | null {
    try {
        const sha: unknown = JSON.parse(body)?.release?.sha
        return typeof sha === 'string' && SHA.test(sha) ? sha : null
    } catch {
        return null
    }
}

export async function productionSha(): Promise<string> {
    const resp = await fetch(PRODUCTION_HEALTH_URL, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    // A 503 (database or S3 down) still names the release that runs, so only the body decides.
    const sha = releaseSha(await resp.text())
    if (!sha) throw new Error(`${PRODUCTION_HEALTH_URL} answered ${resp.status} without a release sha`)
    return sha
}

type MoveOptions = { repository: string; tag: ReleaseTag; commit: string; token: string }

// The Promoter Lambda in safeinsights/iac takes this over (OTTER-1172), so it depends on fetch alone.
export async function moveReleaseTag({ repository, tag, commit, token }: MoveOptions) {
    const github = (path: string, init: { method?: string; body?: string; accept?: string } = {}) =>
        fetch(`${GITHUB_API}/repos/${repository}${path}`, {
            method: init.method ?? 'GET',
            headers: { Accept: init.accept ?? 'application/vnd.github+json', Authorization: `Bearer ${token}` },
            body: init.body,
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
    const failure = async (action: string, resp: Response) =>
        new Error(`could not ${action}: GitHub answered ${resp.status} ${await resp.text()}`)

    const found = await github(`/commits/${commit}`, { accept: 'application/vnd.github.sha' })
    if (!found.ok) throw await failure(`find commit ${commit}`, found)
    const sha = (await found.text()).trim()

    const current = await github(`/git/ref/tags/${tag}`)
    if (!current.ok && current.status !== 404) throw await failure(`read ${tag}`, current)
    if (current.ok && (await current.json()).object.sha === sha) return { sha, moved: false }

    const updated = current.ok
        ? await github(`/git/refs/tags/${tag}`, { method: 'PATCH', body: JSON.stringify({ sha, force: true }) })
        : await github('/git/refs', { method: 'POST', body: JSON.stringify({ ref: `refs/tags/${tag}`, sha }) })
    if (!updated.ok) throw await failure(`move ${tag} to ${sha}`, updated)

    return { sha, moved: true }
}
