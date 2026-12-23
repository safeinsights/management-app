import { describe, expect, it, vi } from 'vitest'
import { extractSignupUrl, randomToken, waitForMessage, type Message } from './mailtm'

describe('waitForMessage', () => {
    it('fetches a message again on the next poll when its fetch failed', async () => {
        vi.useFakeTimers()
        let messageFetches = 0
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string) => {
                if (url.endsWith('/messages')) return Response.json({ 'hydra:member': [{ id: 'm1' }] })
                messageFetches++
                if (messageFetches === 1) return new Response('boom', { status: 500 })
                return Response.json({ id: 'm1', subject: 'Invitation', from: { address: 'a@b.c' }, text: 'hi' })
            }),
        )

        const found = waitForMessage({ id: 'i', address: 'qa-x@b.c', token: 't' }, () => true)
        await vi.advanceTimersByTimeAsync(5_000)

        await expect(found).resolves.toMatchObject({ id: 'm1', subject: 'Invitation' })
        expect(messageFetches).toBe(2)
        vi.unstubAllGlobals()
        vi.useRealTimers()
    })
})

const message = (overrides: Partial<Message>): Message => ({
    id: 'm1',
    subject: '',
    from: '',
    text: '',
    html: '',
    ...overrides,
})

describe('extractSignupUrl', () => {
    it('finds the invitation link in the text body', () => {
        const url = 'https://app.qa.safeinsights.org/account/invitation/0191c3a0-7f2e-7d6e-9c3b-2b0a3f3b1c2d'
        expect(extractSignupUrl(message({ text: `You were invited. Accept here: ${url}.` }))).toBe(url)
    })

    it('decodes entities in an html href and ignores the footer links', () => {
        const html = [
            '<a href="https://app.qa.safeinsights.org/about">About</a>',
            '<a href="https://app.qa.safeinsights.org/account/invitation/abc?utm_source=mail&amp;utm_medium=email">Accept</a>',
        ].join('\n')
        expect(extractSignupUrl(message({ html }))).toBe(
            'https://app.qa.safeinsights.org/account/invitation/abc?utm_source=mail&utm_medium=email',
        )
    })

    it('throws when no invitation link is present', () => {
        expect(() => extractSignupUrl(message({ text: 'see https://example.com/' }))).toThrow(/no invitation url/)
    })
})

describe('randomToken', () => {
    it('is the requested length from the lowercase alphanumeric alphabet', () => {
        for (const length of [1, 10, 33]) {
            expect(randomToken(length)).toMatch(new RegExp(`^[a-z0-9]{${length}}$`))
        }
    })
})
