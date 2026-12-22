// Mirrors the signals SignInFutureResource surface the custom auth flows drive. Like real Clerk,
// one sign-in attempt is shared by every component, and wrong inputs come back as Clerk-shaped
// `{ error }` values instead of throwing.

import { fixtureForEmail, type FakeRole } from './fixtures'

export const MFA_CODE = '424242'

class FakeClerkError extends Error {
    errors: Array<{ code: string; message: string; longMessage?: string }>
    constructor(code: string, message: string) {
        super(message)
        this.name = 'FakeClerkError'
        this.errors = [{ code, message, longMessage: message }]
    }
}

type FakeResult = Promise<{ error: FakeClerkError | null }>

export type FakeSignIn = {
    id: string | null
    status: 'needs_identifier' | 'needs_first_factor' | 'needs_second_factor' | 'needs_new_password' | 'complete'
    identifier: string | null
    createdSessionId: string | null
    supportedSecondFactors: Array<{ strategy: string; safeIdentifier?: string }>
    firstFactorVerification: { status: string | null }
    role: FakeRole | null
    password(params: { identifier: string; password: string }): FakeResult
    create(params: { identifier: string }): FakeResult
    resetPasswordEmailCode: {
        sendCode(): FakeResult
        verifyCode(params: { code: string }): FakeResult
        submitPassword(params: { password: string; signOutOfOtherSessions?: boolean }): FakeResult
    }
    mfa: {
        sendPhoneCode(): FakeResult
        verifyPhoneCode(params: { code: string }): FakeResult
        verifyTOTP(params: { code: string }): FakeResult
        verifyBackupCode(params: { code: string }): FakeResult
    }
    reset(): FakeResult
}

const ok = async () => ({ error: null })
const fail = async (code: string, message: string) => ({ error: new FakeClerkError(code, message) })

let attemptCount = 0

const startAttempt = (identifier: string, role: FakeRole | null) => {
    fakeSignIn.id = `e2e-sign-in-${++attemptCount}`
    fakeSignIn.identifier = identifier
    fakeSignIn.role = role
    fakeSignIn.createdSessionId = null
    fakeSignIn.firstFactorVerification = { status: null }
}

// Every fixture user has MFA enrolled, so a password or a reset always stops at the second factor.
const needSecondFactor = () => {
    fakeSignIn.status = 'needs_second_factor'
    fakeSignIn.supportedSecondFactors = [{ strategy: 'phone_code', safeIdentifier: '+•• ••• ••42' }]
}

const complete = () => {
    fakeSignIn.status = 'complete'
    fakeSignIn.createdSessionId = `e2e-session-${fakeSignIn.role}`
}

const verifySecondFactor = async ({ code }: { code: string }) => {
    if (code !== MFA_CODE || !fakeSignIn.role) return fail('form_code_incorrect', 'Invalid code. Try again.')
    complete()
    return ok()
}

export const fakeSignIn: FakeSignIn = {
    id: null,
    status: 'needs_identifier',
    identifier: null,
    createdSessionId: null,
    supportedSecondFactors: [],
    firstFactorVerification: { status: null },
    role: null,

    // Like Clerk, a rejected call leaves the previous attempt in place.
    async password({ identifier, password }) {
        if (!password || password === 'wrong') {
            return fail('form_password_incorrect', 'Password is incorrect. Try again.')
        }

        // A non-fixture email has no role, so no second factor completes it, mirroring a new
        // Clerk account with no enrolled factors.
        startAttempt(identifier, fixtureForEmail(identifier)?.role ?? null)
        needSecondFactor()
        return ok()
    },

    async create({ identifier }) {
        const role = fixtureForEmail(identifier)?.role
        if (!role) return fail('form_identifier_not_found', "Couldn't find your account.")
        startAttempt(identifier, role)
        fakeSignIn.status = 'needs_first_factor'
        return ok()
    },

    // Clerk takes the reset in order: send the code, verify it once, then submit the new password.
    resetPasswordEmailCode: {
        async sendCode() {
            if (fakeSignIn.status !== 'needs_first_factor') {
                return fail('sign_in_not_started', 'Start a sign-in before sending a reset code.')
            }
            fakeSignIn.firstFactorVerification = { status: 'unverified' }
            return ok()
        },
        async verifyCode({ code }) {
            if (fakeSignIn.firstFactorVerification.status === 'verified') {
                return fail('verification_already_verified', 'This verification has already been verified.')
            }
            if (fakeSignIn.firstFactorVerification.status !== 'unverified') {
                return fail('verification_missing', 'Send a reset code before verifying it.')
            }
            if (code !== MFA_CODE) return fail('form_code_incorrect', 'Invalid code. Try again.')
            fakeSignIn.status = 'needs_new_password'
            fakeSignIn.firstFactorVerification = { status: 'verified' }
            return ok()
        },
        async submitPassword() {
            if (fakeSignIn.status !== 'needs_new_password') {
                return fail('verification_missing', 'Verify the reset code before setting a new password.')
            }
            needSecondFactor()
            return ok()
        },
    },

    mfa: {
        sendPhoneCode: ok,
        verifyPhoneCode: verifySecondFactor,
        verifyTOTP: verifySecondFactor,
        verifyBackupCode: verifySecondFactor,
    },

    async reset() {
        fakeSignIn.id = null
        fakeSignIn.status = 'needs_identifier'
        fakeSignIn.identifier = null
        fakeSignIn.createdSessionId = null
        fakeSignIn.supportedSecondFactors = []
        fakeSignIn.firstFactorVerification = { status: null }
        fakeSignIn.role = null
        return ok()
    },
}
