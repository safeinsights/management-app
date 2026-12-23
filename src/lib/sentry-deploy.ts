const ENVIRONMENT_ATTRIBUTE = 'data-sentry-environment'
const RELEASE_ATTRIBUTE = 'data-sentry-release'

// The deploy cuts RELEASE_SHA to this length, and the build names its Sentry release to match.
const RELEASE_SHA_LENGTH = 7

export type DeployEnv = Record<string, string | undefined>

export function sentryReleaseName(sha?: string) {
    return sha?.slice(0, RELEASE_SHA_LENGTH) || undefined
}

export function sentryDeployOptions(environment?: string | null, release?: string | null) {
    return { environment: environment || 'development', release: release || 'unknown' }
}

export function sentryDeployOptionsFromEnv(env: DeployEnv) {
    return sentryDeployOptions(env.ENVIRONMENT_ID, sentryReleaseName(env.RELEASE_SHA))
}

// One build serves every environment, so the browser bundle cannot inline these. The root layout
// renders the server's runtime values onto <html> instead (OTTER-879).
export function sentryDeployAttributes(env: DeployEnv) {
    return { [ENVIRONMENT_ATTRIBUTE]: env.ENVIRONMENT_ID, [RELEASE_ATTRIBUTE]: sentryReleaseName(env.RELEASE_SHA) }
}

// <html> exists before any script runs, so the attributes are readable when Sentry initializes.
export function sentryDeployOptionsFromDocument(root: Element = document.documentElement) {
    return sentryDeployOptions(root.getAttribute(ENVIRONMENT_ATTRIBUTE), root.getAttribute(RELEASE_ATTRIBUTE))
}
