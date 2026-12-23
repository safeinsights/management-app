import { describe, expect, it, vi } from '@/tests/unit.helpers'
import { moveReleaseTag, productionSha } from '../bin/lib/release-tag'

const SHORT_SHA = '151f3d2'
const FULL_SHA = '151f3d2c2d170b3e3e96768e9f80cf98564879e3'
const OLD_SHA = '07f194cda50035d0a793ef7501c005a8c1a9c8f5'
const TOKEN = 'test-token'
const REPO_API = 'https://api.github.com/repos/safeinsights/management-app'

const FIND_COMMIT = `GET ${REPO_API}/commits/${SHORT_SHA}`
const READ_TAG = `GET ${REPO_API}/git/ref/tags/release/stable`
const CREATE_TAG = `POST ${REPO_API}/git/refs`
const UPDATE_TAG = `PATCH ${REPO_API}/git/refs/tags/release/stable`

function mockFetch(answers: Record<string, () => Response>) {
    const requests: { request: string; body: unknown }[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        const request = `${init?.method ?? 'GET'} ${url}`
        requests.push({ request, body: init?.body ? JSON.parse(String(init.body)) : undefined })
        const answer = answers[request]
        if (!answer) throw new Error(`unexpected request: ${request}`)
        return answer()
    })
    return requests
}

const tagOn = (sha: string) => () => Response.json({ object: { type: 'commit', sha } })
const status = (code: number) => () => new Response('GitHub says no', { status: code })
const foundCommit = () => new Response(FULL_SHA)

const moveStableTag = () =>
    moveReleaseTag({
        repository: 'safeinsights/management-app',
        tag: 'release/stable',
        commit: SHORT_SHA,
        token: TOKEN,
    })

describe('productionSha', () => {
    const PRODUCTION = 'GET https://app.safeinsights.org/api/health'

    it('asks only Production', async () => {
        const requests = mockFetch({
            [PRODUCTION]: () => Response.json({ status: 'ok', release: { tag: 'v1.8.0', sha: SHORT_SHA } }),
        })

        expect(await productionSha()).toBe(SHORT_SHA)
        expect(requests.map(({ request }) => request)).toEqual([PRODUCTION])
    })

    it('reads the sha from a 503, because an outage does not change the release', async () => {
        mockFetch({
            [PRODUCTION]: () => Response.json({ status: 'error', release: { sha: SHORT_SHA } }, { status: 503 }),
        })

        expect(await productionSha()).toBe(SHORT_SHA)
    })

    it.each([
        ['an HTML page', 404, '<!DOCTYPE html><html></html>'],
        ['an empty body', 502, ''],
        ['no release', 200, '{"status":"ok"}'],
        ['a null sha', 200, '{"release":{"tag":null,"sha":null}}'],
        ['a tag name as the sha', 200, '{"release":{"sha":"v1.8.0"}}'],
    ])('rejects %s', async (_label, code, body) => {
        mockFetch({ [PRODUCTION]: () => new Response(body, { status: code }) })

        await expect(productionSha()).rejects.toThrow(`answered ${code} without a release sha`)
    })
})

describe('moveReleaseTag', () => {
    it('moves an existing tag to the full sha of the commit', async () => {
        const requests = mockFetch({
            [FIND_COMMIT]: foundCommit,
            [READ_TAG]: tagOn(OLD_SHA),
            [UPDATE_TAG]: tagOn(FULL_SHA),
        })

        expect(await moveStableTag()).toEqual({ sha: FULL_SHA, moved: true })
        expect(requests.at(-1)).toEqual({ request: UPDATE_TAG, body: { sha: FULL_SHA, force: true } })
    })

    it('creates the tag when it does not exist', async () => {
        const requests = mockFetch({
            [FIND_COMMIT]: foundCommit,
            [READ_TAG]: status(404),
            [CREATE_TAG]: tagOn(FULL_SHA),
        })

        expect(await moveStableTag()).toEqual({ sha: FULL_SHA, moved: true })
        expect(requests.at(-1)).toEqual({
            request: CREATE_TAG,
            body: { ref: 'refs/tags/release/stable', sha: FULL_SHA },
        })
    })

    it('writes nothing when the tag is already on the commit', async () => {
        const requests = mockFetch({ [FIND_COMMIT]: foundCommit, [READ_TAG]: tagOn(FULL_SHA) })

        expect(await moveStableTag()).toEqual({ sha: FULL_SHA, moved: false })
        expect(requests.map(({ request }) => request)).toEqual([FIND_COMMIT, READ_TAG])
    })

    it('sends the token to GitHub', async () => {
        mockFetch({ [FIND_COMMIT]: foundCommit, [READ_TAG]: tagOn(FULL_SHA) })

        await moveStableTag()

        const headers = vi.mocked(fetch).mock.calls.map(([, init]) => new Headers(init?.headers).get('Authorization'))
        expect(headers).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`])
    })

    it.each([
        ['the commit lookup', 422, { [FIND_COMMIT]: status(422) }, 1],
        ['reading the tag', 500, { [FIND_COMMIT]: foundCommit, [READ_TAG]: status(500) }, 2],
        ['the update', 403, { [FIND_COMMIT]: foundCommit, [READ_TAG]: tagOn(OLD_SHA), [UPDATE_TAG]: status(403) }, 3],
    ])('stops and reports when %s fails', async (_label, code, answers, requestCount) => {
        const requests = mockFetch(answers)

        const error = await moveStableTag().catch((err: Error) => err)

        expect(error).toBeInstanceOf(Error)
        expect((error as Error).message).toContain(`GitHub answered ${code} GitHub says no`)
        expect((error as Error).message).not.toContain(TOKEN)
        expect(requests).toHaveLength(requestCount)
    })
})
