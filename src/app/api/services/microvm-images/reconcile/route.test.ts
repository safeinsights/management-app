import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import { mockClient } from 'aws-sdk-client-mock'
import { reconcileImages } from '@/server/microvm/reconcile'
import * as apiHandler from './route'

vi.mock('@/lib/logger', () => ({
    __esModule: true,
    default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/server/microvm/reconcile', () => ({
    reconcileImages: vi.fn(async () => ({ timedOut: 0, started: 0, deleted: 0 })),
}))

const RECONCILE_TOKEN = 'test-reconcile-token'
const WEBHOOK_SECRET = 'test-codebuild-webhook-secret'
// Unique so no other test file shares this ARN's cache entry.
const RECONCILE_ARN = 'arn:aws:secretsmanager:us-east-1:123:secret:reconcile-route-test'

const secretsManagerMock = mockClient(SecretsManagerClient)
const ORIGINAL_ENV = process.env

beforeEach(() => {
    process.env = {
        ...ORIGINAL_ENV,
        CODEBUILD_WEBHOOK_SECRET: WEBHOOK_SECRET,
        MICROVM_RECONCILE_SECRET_ARN: RECONCILE_ARN,
    }
    secretsManagerMock.reset()
    secretsManagerMock
        .on(GetSecretValueCommand, { SecretId: RECONCILE_ARN })
        .resolves({ SecretString: JSON.stringify({ token: RECONCILE_TOKEN }) })
    vi.mocked(reconcileImages).mockClear()
})

afterEach(() => {
    process.env = ORIGINAL_ENV
})

const post = (token?: string) =>
    apiHandler.POST(
        new Request('http://localhost/api/services/microvm-images/reconcile', {
            method: 'POST',
            headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
            body: '{}',
        }),
    )

test('accepts the reconcile token', async () => {
    expect((await post(RECONCILE_TOKEN)).status).toBe(200)
    expect(reconcileImages).toHaveBeenCalledTimes(1)
})

// The CodeBuild secret is for the build result routes. Accepting it here would let either caller
// stand in for the other.
test('refuses the CodeBuild webhook secret', async () => {
    expect((await post(WEBHOOK_SECRET)).status).toBe(401)
    expect(reconcileImages).not.toHaveBeenCalled()
})

test('refuses a request with no token', async () => {
    expect((await post()).status).toBe(401)
    expect(reconcileImages).not.toHaveBeenCalled()
})

test('refuses every token when no reconcile secret is configured', async () => {
    delete process.env.MICROVM_RECONCILE_SECRET_ARN
    expect((await post(RECONCILE_TOKEN)).status).toBe(401)
    expect((await post(WEBHOOK_SECRET)).status).toBe(401)
    expect(reconcileImages).not.toHaveBeenCalled()
})
