import { Routes } from '@/lib/routes'
import { keyGenerationUrl } from '@/lib/user-key-redirect'
import {
    advancesSignIn,
    clerkApiError,
    db,
    describe,
    expect,
    findFieldErrorShownOnce,
    fireEvent,
    getAuditEntries,
    insertKeylessInvitedUser,
    it,
    type Mock,
    mockSignIn,
    renderWithProviders,
    screen,
    userEvent,
    vi,
    waitFor,
} from '@/tests/unit.helpers'
import { flushDeferred } from '@/tests/vitest.setup'
import { useAuth } from '@clerk/nextjs'
import { memoryRouter } from 'next-router-mock'
import { PendingReset } from './pending-reset'
import type { ResetAttempt } from './use-pending-reset'

const VALID_PASSWORD = 'Passw0rd!'
const RESET_ATTEMPT: ResetAttempt = { identifier: 'ada@example.com', attemptId: 'sia_reset' }

const mockCompletedReset = (status = 'needs_first_factor') => {
    const signIn = mockSignIn({ status, id: RESET_ATTEMPT.attemptId, identifier: RESET_ATTEMPT.identifier })
    signIn.resetPasswordEmailCode.verifyCode = advancesSignIn(signIn, 'needs_new_password')
    signIn.resetPasswordEmailCode.submitPassword = advancesSignIn(signIn, 'complete')
    ;(useAuth as Mock).mockReturnValue({ isLoaded: true, getToken: vi.fn() })
    return signIn
}

const renderReset = (attempt: ResetAttempt = RESET_ATTEMPT) => renderWithProviders(<PendingReset attempt={attempt} />)

const clickUpdatePassword = () => fireEvent.click(screen.getByRole('button', { name: /update password/i }))

const fillAndSubmit = async () => {
    await userEvent.type(screen.getByLabelText('Verification code'), '123456')
    await userEvent.type(screen.getByLabelText('New password'), VALID_PASSWORD)
    await userEvent.type(screen.getByLabelText('Confirm New password'), VALID_PASSWORD)
    clickUpdatePassword()
}

const submitReset = async (attempt?: ResetAttempt) => {
    renderReset(attempt)
    await fillAndSubmit()
}

// A completed reset hands back a live session, so this screen is a sign-in like any other. It used
// to push straight at redirect_url, skipping the invite, the key detour and the login record.
describe('PendingReset', () => {
    it('routes a keyless user through key generation once the reset completes', async () => {
        const { user } = await insertKeylessInvitedUser()
        memoryRouter.setCurrentUrl('/account/reset-password?redirect_url=%2Fopenstax-lab%2Fdashboard')
        const signIn = mockCompletedReset()

        await submitReset()

        await waitFor(() =>
            expect(memoryRouter.asPath).toBe(
                `/account/keys?redirect_url=${encodeURIComponent('/openstax-lab/dashboard')}`,
            ),
        )
        expect(signIn.resetPasswordEmailCode.verifyCode).toHaveBeenCalledWith({ code: '123456' })
        expect(signIn.finalize).toHaveBeenCalledOnce()

        // Neither implies the other: the reset is what the user did, the login is what they now hold.
        await flushDeferred()
        const events = (await getAuditEntries(user.id, 'USER')).map((entry) => entry.eventType)
        expect(events).toContain('RESET_PASSWORD')
        expect(events).toContain('LOGGED_IN')
    })

    it('accepts a pending invite before sending the user on', async () => {
        const { user, invitingOrg, invite } = await insertKeylessInvitedUser()
        memoryRouter.setCurrentUrl(`/account/reset-password?invite_id=${invite.id}`)
        mockCompletedReset()

        await submitReset()

        // The join writes the membership partway through the mutation, so waiting on the row alone
        // returns while the rest of the flow still runs. The landing is what closes it.
        await waitFor(() =>
            expect(memoryRouter.asPath).toBe(keyGenerationUrl(Routes.orgDashboard({ orgSlug: invitingOrg.slug }))),
        )

        const membership = await db
            .selectFrom('orgUser')
            .select('id')
            .where('userId', '=', user.id)
            .where('orgId', '=', invitingOrg.id)
            .executeTakeFirst()
        expect(membership).toBeDefined()
    })

    it('shows a confirm password error one time, with the error icon', async () => {
        mockCompletedReset()
        renderReset()

        await userEvent.type(screen.getByLabelText('New password'), VALID_PASSWORD)
        await userEvent.type(screen.getByLabelText('Confirm New password'), `${VALID_PASSWORD}x`)
        await userEvent.tab()

        await findFieldErrorShownOnce('Passwords do not match. Please re-enter them.')
    })

    it('shows the incorrect-code message when Clerk rejects the verification code', async () => {
        const signIn = mockCompletedReset()
        signIn.resetPasswordEmailCode.verifyCode = vi
            .fn()
            .mockResolvedValue(clerkApiError('form_code_incorrect', 'Incorrect code'))

        await submitReset()

        expect(await screen.findByText('Incorrect verification code. Please try again.')).toBeInTheDocument()
        expect(signIn.resetPasswordEmailCode.submitPassword).not.toHaveBeenCalled()
    })

    // A rejected new password leaves the code verified; sending it again would fail as already used.
    it('sends only the new password on a retry after Clerk rejected the first one', async () => {
        await insertKeylessInvitedUser()
        memoryRouter.setCurrentUrl('/account/reset-password')
        const signIn = mockCompletedReset()
        signIn.resetPasswordEmailCode.submitPassword = vi
            .fn()
            .mockResolvedValueOnce(clerkApiError('form_password_pwned', 'Password has been found in a data breach.'))
            .mockImplementation(advancesSignIn(signIn, 'complete'))

        await submitReset()
        await waitFor(() => expect(signIn.resetPasswordEmailCode.submitPassword).toHaveBeenCalledOnce())
        await waitFor(() => expect(screen.getByRole('button', { name: /update password/i })).toBeEnabled())
        clickUpdatePassword()

        await waitFor(() => expect(memoryRouter.asPath).toBe(Routes.accountKeys))
        expect(signIn.resetPasswordEmailCode.verifyCode).toHaveBeenCalledOnce()
        expect(signIn.resetPasswordEmailCode.submitPassword).toHaveBeenCalledTimes(2)
        expect(signIn.resetPasswordEmailCode.submitPassword).toHaveBeenLastCalledWith({
            password: VALID_PASSWORD,
            signOutOfOtherSessions: false,
        })
    })

    // The code screen also follows an unknown email; a leftover verified attempt must not take its password.
    it('rejects any code after an unknown email without calling Clerk', async () => {
        const signIn = mockCompletedReset('needs_new_password')

        await submitReset({ identifier: null, attemptId: null })

        expect(await screen.findByText('Incorrect verification code. Please try again.')).toBeInTheDocument()
        expect(signIn.resetPasswordEmailCode.verifyCode).not.toHaveBeenCalled()
        expect(signIn.resetPasswordEmailCode.submitPassword).not.toHaveBeenCalled()
    })

    it('refuses to continue when another flow replaced the sign-in attempt', async () => {
        const signIn = mockCompletedReset()
        renderReset()

        signIn.id = 'sia_other'
        signIn.status = 'needs_new_password'
        await fillAndSubmit()

        expect(
            await screen.findByText('This reset has expired. Please resend the verification code.'),
        ).toBeInTheDocument()
        expect(signIn.resetPasswordEmailCode.verifyCode).not.toHaveBeenCalled()
        expect(signIn.resetPasswordEmailCode.submitPassword).not.toHaveBeenCalled()
    })

    it('restarts the reset for the same email when the code is resent', async () => {
        await insertKeylessInvitedUser()
        memoryRouter.setCurrentUrl('/account/reset-password')
        const signIn = mockCompletedReset()
        signIn.create = vi.fn(async () => {
            signIn.id = 'sia_resent'
            signIn.status = 'needs_first_factor'
            return { error: null }
        })
        renderReset()

        fireEvent.click(screen.getByRole('button', { name: /resend verification code/i }))
        await waitFor(() => expect(signIn.resetPasswordEmailCode.sendCode).toHaveBeenCalledOnce())
        expect(signIn.create).toHaveBeenCalledWith({ identifier: 'ada@example.com' })

        await fillAndSubmit()

        await waitFor(() => expect(memoryRouter.asPath).toBe(Routes.accountKeys))
        expect(signIn.resetPasswordEmailCode.verifyCode).toHaveBeenCalledWith({ code: '123456' })
    })

    it('shows why a resend failed', async () => {
        const signIn = mockCompletedReset()
        signIn.resetPasswordEmailCode.sendCode = vi
            .fn()
            .mockResolvedValue(
                clerkApiError('too_many_requests', 'Too many requests.', 'Too many requests. Try later.'),
            )
        renderReset()

        fireEvent.click(screen.getByRole('button', { name: /resend verification code/i }))

        expect(await screen.findByText('Too many requests. Try later.')).toBeInTheDocument()
    })

    it('moves an SMS-only user on to the MFA step when the reset needs a second factor', async () => {
        const signIn = mockCompletedReset()
        signIn.supportedSecondFactors = [{ strategy: 'phone_code', safeIdentifier: '+•• ••• ••42' }]
        signIn.resetPasswordEmailCode.submitPassword = advancesSignIn(signIn, 'needs_second_factor')

        await submitReset()

        expect(await screen.findByText('Multi-Factor Authentication required')).toBeInTheDocument()
        expect(signIn.mfa.sendPhoneCode).toHaveBeenCalledOnce()
        expect(signIn.finalize).not.toHaveBeenCalled()
    })

    it('lets the user choose a method without an SMS code when an authenticator app is set up', async () => {
        const signIn = mockCompletedReset()
        signIn.supportedSecondFactors = [{ strategy: 'phone_code' }, { strategy: 'totp' }]
        signIn.resetPasswordEmailCode.submitPassword = advancesSignIn(signIn, 'needs_second_factor')

        await submitReset()

        expect(await screen.findByText('Multi-Factor Authentication required')).toBeInTheDocument()
        expect(signIn.mfa.sendPhoneCode).not.toHaveBeenCalled()
    })

    // The new password is set by then; submitting it again would fail on the finished attempt.
    it('retries only the session step when it fails after the new password was set', async () => {
        await insertKeylessInvitedUser()
        memoryRouter.setCurrentUrl('/account/reset-password')
        const signIn = mockCompletedReset()
        signIn.finalize = vi
            .fn()
            .mockResolvedValueOnce(clerkApiError('network_error', 'Network error. Try again.'))
            .mockResolvedValue({ error: null })

        await submitReset()
        await waitFor(() => expect(signIn.finalize).toHaveBeenCalledOnce())
        await waitFor(() => expect(screen.getByRole('button', { name: /update password/i })).toBeEnabled())
        clickUpdatePassword()

        await waitFor(() => expect(memoryRouter.asPath).toBe(Routes.accountKeys))
        expect(signIn.resetPasswordEmailCode.verifyCode).toHaveBeenCalledOnce()
        expect(signIn.resetPasswordEmailCode.submitPassword).toHaveBeenCalledOnce()
        expect(signIn.finalize).toHaveBeenCalledTimes(2)
    })

    it('retries only the SMS send when it fails after the new password was set', async () => {
        const signIn = mockCompletedReset()
        signIn.supportedSecondFactors = [{ strategy: 'phone_code', safeIdentifier: '+•• ••• ••42' }]
        signIn.resetPasswordEmailCode.submitPassword = advancesSignIn(signIn, 'needs_second_factor')
        signIn.mfa.sendPhoneCode = vi
            .fn()
            .mockResolvedValueOnce(clerkApiError('too_many_requests', 'Too many requests.'))
            .mockResolvedValue({ error: null })

        await submitReset()
        await waitFor(() => expect(signIn.mfa.sendPhoneCode).toHaveBeenCalledOnce())
        await waitFor(() => expect(screen.getByRole('button', { name: /update password/i })).toBeEnabled())
        clickUpdatePassword()

        expect(await screen.findByText('Multi-Factor Authentication required')).toBeInTheDocument()
        expect(signIn.resetPasswordEmailCode.submitPassword).toHaveBeenCalledOnce()
        expect(signIn.mfa.sendPhoneCode).toHaveBeenCalledTimes(2)
    })

    it('keeps resend unavailable while the code is being verified', async () => {
        const signIn = mockCompletedReset()
        let finishVerify: () => void = () => {}
        signIn.resetPasswordEmailCode.verifyCode = vi.fn(
            () =>
                new Promise<{ error: null }>((resolve) => {
                    finishVerify = () => {
                        signIn.status = 'needs_new_password'
                        resolve({ error: null })
                    }
                }),
        )

        await submitReset()
        await waitFor(() => expect(signIn.resetPasswordEmailCode.verifyCode).toHaveBeenCalledOnce())

        expect(screen.getByRole('button', { name: /resend verification code/i })).toBeDisabled()
        fireEvent.click(screen.getByRole('button', { name: /resend verification code/i }))
        finishVerify()

        await waitFor(() => expect(signIn.resetPasswordEmailCode.submitPassword).toHaveBeenCalledOnce())
        expect(signIn.create).not.toHaveBeenCalled()
    })

    it('does not set the password when another flow replaced the attempt during verification', async () => {
        const signIn = mockCompletedReset()
        signIn.resetPasswordEmailCode.verifyCode = vi.fn(async () => {
            signIn.id = 'sia_other'
            return { error: null }
        })

        await submitReset()

        expect(
            await screen.findByText('This reset has expired. Please resend the verification code.'),
        ).toBeInTheDocument()
        expect(signIn.resetPasswordEmailCode.submitPassword).not.toHaveBeenCalled()
    })

    it('resends for an unknown email the same way as for a real account', async () => {
        const signIn = mockCompletedReset()
        renderReset({ identifier: null, attemptId: null })

        fireEvent.click(screen.getByRole('button', { name: /resend verification code/i }))

        await waitFor(() => expect(screen.getByRole('button', { name: /resend verification code/i })).toBeDisabled())
        expect(screen.queryByText('An unknown error occurred, please try again later.')).not.toBeInTheDocument()
        expect(signIn.create).not.toHaveBeenCalled()
    })
})
