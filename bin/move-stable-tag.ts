#!/usr/bin/env node
import { moveReleaseTag, productionSha } from './lib/release-tag.ts'

const STABLE_TAG = 'release/stable'

async function main() {
    const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repository } = process.env
    if (!token || !repository) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY must be set')

    const { sha, moved } = await moveReleaseTag({ repository, tag: STABLE_TAG, commit: await productionSha(), token })
    process.stdout.write(`${STABLE_TAG} ${moved ? 'moved to' : 'is already on'} ${sha}\n`)
}

main().catch((err: Error) => {
    // An annotation is one line, and GitHub's error bodies are not.
    const reason = err.message.replaceAll('\n', ' ')
    process.stdout.write(`::error title=${STABLE_TAG} not updated::CI may test the wrong stable build. ${reason}\n`)
    process.exitCode = 1
})
