import { describe, expect, it } from '@/tests/unit.helpers'
import {
    sentryDeployAttributes,
    sentryDeployOptions,
    sentryDeployOptionsFromDocument,
    sentryDeployOptionsFromEnv,
    sentryReleaseName,
} from './sentry-deploy'

describe('sentryReleaseName', () => {
    it('cuts a full commit sha to the deployed length', () => {
        expect(sentryReleaseName('151f3d2c2d170b3e3e96768e9f80cf98564879e3')).toBe('151f3d2')
        expect(sentryReleaseName('151f3d2')).toBe('151f3d2')
    })

    it('has no name without a sha', () => {
        expect(sentryReleaseName(undefined)).toBeUndefined()
        expect(sentryReleaseName('')).toBeUndefined()
    })
})

describe('sentryDeployOptions', () => {
    it('passes deployed values through', () => {
        expect(sentryDeployOptions('staging', 'v1.6.9')).toEqual({ environment: 'staging', release: 'v1.6.9' })
    })

    it('falls back when a value is missing or empty', () => {
        const fallback = { environment: 'development', release: 'unknown' }
        expect(sentryDeployOptions(undefined, null)).toEqual(fallback)
        expect(sentryDeployOptions('', '')).toEqual(fallback)
    })

    it('reads the runtime environment id and release sha, not the tag', () => {
        const env = { ENVIRONMENT_ID: 'dev', RELEASE_SHA: 'a6ac032', RELEASE_TAG: 'v1.6.8' }
        expect(sentryDeployOptionsFromEnv(env)).toEqual({ environment: 'dev', release: 'a6ac032' })
    })

    it('does not name the release after the tag when the sha is missing', () => {
        expect(sentryDeployOptionsFromEnv({ RELEASE_TAG: 'v1.6.8' }).release).toBe('unknown')
    })
})

describe('sentry deploy attributes', () => {
    it('renders the runtime values as html attributes', () => {
        const env = { ENVIRONMENT_ID: 'dev', RELEASE_SHA: 'a6ac032', RELEASE_TAG: 'v1.6.8' }
        expect(sentryDeployAttributes(env)).toEqual({
            'data-sentry-environment': 'dev',
            'data-sentry-release': 'a6ac032',
        })
    })

    it('leaves the attributes unset outside a deployment', () => {
        expect(sentryDeployAttributes({})).toEqual({
            'data-sentry-environment': undefined,
            'data-sentry-release': undefined,
        })
    })

    it('gives the browser the same options as the server', () => {
        const root = document.createElement('html')
        const env = { ENVIRONMENT_ID: 'production', RELEASE_SHA: 'a6ac032', RELEASE_TAG: 'v1.6.8' }
        const attributes = sentryDeployAttributes(env)
        Object.entries(attributes).forEach(([name, value]) => root.setAttribute(name, value ?? ''))

        expect(sentryDeployOptionsFromDocument(root)).toEqual({ environment: 'production', release: 'a6ac032' })
        expect(sentryDeployOptionsFromDocument(root)).toEqual(sentryDeployOptionsFromEnv(env))
    })

    it('falls back when the page carries no attributes', () => {
        expect(sentryDeployOptionsFromDocument(document.createElement('html'))).toEqual({
            environment: 'development',
            release: 'unknown',
        })
    })
})
