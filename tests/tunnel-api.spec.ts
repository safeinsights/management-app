import { randomUUID } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { expect, readTestSupportFile, test } from './e2e.helpers'

// What unit tests cannot show: that these calls reach their handlers at all. A route the proxy does
// not exempt answers with a redirect to the signin page, which a Setup App would follow.

const LEG = { studyId: randomUUID(), legId: randomUUID() }
const ROUTES = [
    { method: 'PUT', path: '/tunnel/keys' },
    { method: 'GET', path: '/tunnel/peer-key' },
    { method: 'GET', path: '/tunnel/relay-session' },
    { method: 'POST', path: '/tunnel/status' },
    { method: 'GET', path: '/tunnel/consumed' },
]

test('the tunnel API answers an unsigned call itself', { tag: '@api' }, async ({ request }) => {
    for (const { method, path } of ROUTES) {
        const response = await request.fetch(path, { method, maxRedirects: 0 })
        expect(response.status(), path).toBe(401)
        expect(await response.json()).toEqual({ error: 'Invalid or expired token' })
    }
})

test('the tunnel API takes an enclave token and keeps it off other legs', { tag: '@api' }, async ({ request }) => {
    const token = jwt.sign({ iss: 'openstax', aud: 'safeinsights:bma' }, await readTestSupportFile('private_key.pem'), {
        algorithm: 'RS256',
        expiresIn: 60,
    })
    const response = await request.get('/tunnel/peer-key', {
        params: LEG,
        headers: { authorization: `Bearer ${token}` },
        maxRedirects: 0,
    })
    expect(response.status()).toBe(403)
    expect(await response.json()).toEqual({ error: 'not a party of a live run of this leg' })
})
