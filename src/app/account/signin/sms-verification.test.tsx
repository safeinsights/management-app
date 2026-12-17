import { describe, expect, it, renderWithProviders, screen, userEvent, vi, waitFor } from '@/tests/unit.helpers'
import { useForm } from '@mantine/form'
import { notifications } from '@mantine/notifications'
import type { SignInResource } from '@clerk/nextjs/types'
import { SmsVerification } from './sms-verification'

const Harness = ({ signIn }: { signIn: SignInResource }) => {
    const form = useForm({ initialValues: { code: '' } })
    return <SmsVerification signIn={signIn} phoneNumber="+15555550100" form={form} isVerifyingCode={false} />
}

const resendWith = async (prepareSecondFactor: () => Promise<unknown>) => {
    renderWithProviders(<Harness signIn={{ prepareSecondFactor } as unknown as SignInResource} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Resend code' }))
}

describe('SmsVerification', () => {
    it('confirms a resent code', async () => {
        await resendWith(vi.fn().mockResolvedValue({}))

        await waitFor(() =>
            expect(notifications.show).toHaveBeenCalledWith(
                expect.objectContaining({ title: 'A new code has been sent!' }),
            ),
        )
    })

    // OTTER-976: the catch called the browser's window.reportError, so no toast appeared.
    it('shows an error toast with a reference when the resend fails', async () => {
        await resendWith(vi.fn().mockRejectedValue(new Error('Too many requests')))

        await waitFor(() =>
            expect(notifications.show).toHaveBeenCalledWith(
                expect.objectContaining({
                    title: 'Error resending code',
                    'data-toast-kind': 'error',
                    message: expect.stringMatching(/^Too many requests\nReference: /),
                }),
            ),
        )
    })
})
