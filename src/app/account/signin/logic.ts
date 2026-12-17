// True while the shared signals sign-in waits for its second factor.
export type MFAState = boolean

// Signals methods return their error instead of throwing; rethrowing keeps the existing catch paths.
export const throwOnClerkError = async (call: Promise<{ error: unknown }>) => {
    const { error } = await call
    if (error) throw error
}
