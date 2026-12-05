import { beforeEach, describe, expect, it } from '@/tests/unit.helpers'
import { ROLE_FIXTURES } from './fixtures'
import { fakeSignIn, MFA_CODE } from './sign-in-resource'

const researcherEmail = ROLE_FIXTURES.researcher.email

describe('fake signals sign-in', () => {
    beforeEach(async () => {
        await fakeSignIn.reset()
    })

    it('returns a Clerk-shaped error for a wrong password instead of throwing', async () => {
        const { error } = await fakeSignIn.password({ identifier: researcherEmail, password: 'wrong' })

        expect(error?.errors[0].code).toBe('form_password_incorrect')
    })

    it('completes a fixture sign-in after the MFA code', async () => {
        await fakeSignIn.password({ identifier: researcherEmail, password: 'whatever' })
        expect(fakeSignIn.status).toBe('needs_second_factor')

        const { error } = await fakeSignIn.mfa.verifyPhoneCode({ code: MFA_CODE })

        expect(error).toBeNull()
        expect(fakeSignIn.status).toBe('complete')
        expect(fakeSignIn.createdSessionId).toBe('e2e-session-researcher')
    })

    it('rejects a wrong MFA code', async () => {
        await fakeSignIn.password({ identifier: researcherEmail, password: 'whatever' })

        const { error } = await fakeSignIn.mfa.verifyTOTP({ code: '000000' })

        expect(error?.errors[0].code).toBe('form_code_incorrect')
        expect(fakeSignIn.status).toBe('needs_second_factor')
    })

    it('never completes an email with no fixture, as a new account has no factors', async () => {
        await fakeSignIn.password({ identifier: 'nobody@example.com', password: 'whatever' })

        const { error } = await fakeSignIn.mfa.verifyPhoneCode({ code: MFA_CODE })

        expect(error?.errors[0].code).toBe('form_code_incorrect')
        expect(fakeSignIn.status).toBe('needs_second_factor')
    })

    it('gives every new attempt its own id', async () => {
        await fakeSignIn.create({ identifier: researcherEmail })
        const firstId = fakeSignIn.id

        await fakeSignIn.create({ identifier: researcherEmail })

        expect(fakeSignIn.id).not.toBe(firstId)
    })

    it('keeps the previous attempt when a new one is rejected', async () => {
        await fakeSignIn.create({ identifier: researcherEmail })
        const firstId = fakeSignIn.id

        await fakeSignIn.create({ identifier: 'nobody@example.com' })
        await fakeSignIn.password({ identifier: researcherEmail, password: 'wrong' })

        expect(fakeSignIn.id).toBe(firstId)
        expect(fakeSignIn.status).toBe('needs_first_factor')
    })

    it('reports an unknown email when a password reset starts', async () => {
        const { error } = await fakeSignIn.create({ identifier: 'nobody@example.com' })

        expect(error?.errors[0].code).toBe('form_identifier_not_found')
    })

    it('takes a reset through code, new password and second factor', async () => {
        await fakeSignIn.create({ identifier: researcherEmail })
        await fakeSignIn.resetPasswordEmailCode.sendCode()
        await fakeSignIn.resetPasswordEmailCode.verifyCode({ code: MFA_CODE })
        expect(fakeSignIn.status).toBe('needs_new_password')

        await fakeSignIn.resetPasswordEmailCode.submitPassword({ password: 'N3w-password!' })
        expect(fakeSignIn.status).toBe('needs_second_factor')

        await fakeSignIn.mfa.verifyPhoneCode({ code: MFA_CODE })
        expect(fakeSignIn.status).toBe('complete')
        expect(fakeSignIn.createdSessionId).toBe('e2e-session-researcher')
    })

    it('refuses a reset code that was never sent', async () => {
        await fakeSignIn.create({ identifier: researcherEmail })

        const { error } = await fakeSignIn.resetPasswordEmailCode.verifyCode({ code: MFA_CODE })

        expect(error).not.toBeNull()
        expect(fakeSignIn.status).toBe('needs_first_factor')
    })

    it('refuses a reset code a second time', async () => {
        await fakeSignIn.create({ identifier: researcherEmail })
        await fakeSignIn.resetPasswordEmailCode.sendCode()
        await fakeSignIn.resetPasswordEmailCode.verifyCode({ code: MFA_CODE })

        const { error } = await fakeSignIn.resetPasswordEmailCode.verifyCode({ code: MFA_CODE })

        expect(error?.errors[0].code).toBe('verification_already_verified')
    })

    it('refuses a new password before the reset code is verified', async () => {
        await fakeSignIn.create({ identifier: researcherEmail })
        await fakeSignIn.resetPasswordEmailCode.sendCode()

        const { error } = await fakeSignIn.resetPasswordEmailCode.submitPassword({ password: 'N3w-password!' })

        expect(error).not.toBeNull()
        expect(fakeSignIn.status).toBe('needs_first_factor')
    })
})
