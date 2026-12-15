import { semanticColor } from '@/theme/tokens'
import { InputError, reportError } from '@/components/errors'
import OtpInput from '@/components/otp-input'
import { SignInResource } from '@clerk/nextjs/types'
import { Anchor, Box, Button, Group, Text, Title } from '@mantine/core'
import { UseFormReturnType } from '@mantine/form'
import { showToast } from '@/components/toast-notifications'
import { useState } from 'react'

interface SmsVerificationProps {
    signIn: SignInResource | null
    phoneNumber?: string
    form: UseFormReturnType<{ code: string }>
    isVerifyingCode: boolean
}

export const SmsVerification = ({ signIn, phoneNumber, form, isVerifyingCode }: SmsVerificationProps) => {
    const [canResendCode, setCanResendCode] = useState(true)

    const resendCode = async () => {
        if (!signIn) return
        try {
            if (canResendCode) {
                await signIn.prepareSecondFactor({ strategy: 'phone_code' })
                showToast({ category: 'success', title: 'A new code has been sent!' })
                setCanResendCode(false)
                setTimeout(() => setCanResendCode(true), 30000)
            }
        } catch (error) {
            reportError(error, 'Error resending code')
        }
    }

    return (
        <>
            <Text>
                {`We've sent a 6-digit code to your phone number ending in ${phoneNumber?.slice(-4)}. Please enter it below to continue.`}
            </Text>
            <Title order={4} ta="center" mt="xs" mb="-xs">
                Enter your code
            </Title>
            <OtpInput form={form} errorId="sms-code-error" />
            <Box id="sms-code-error">
                <InputError error={form.errors.code} />
            </Box>
            <Button
                type="submit"
                w="100%"
                size="lg"
                radius="sm"
                mt="xs"
                loading={isVerifyingCode}
                disabled={!/\d{6,}/.test(form.values.code)}
            >
                Verify code
            </Button>
            <Group>
                <Text fz="sm" c={semanticColor('text.secondary')}>
                    Didn’t receive a code?{' '}
                    <Anchor
                        component="button"
                        type="button"
                        c={semanticColor('link.default')}
                        fz="sm"
                        underline="always"
                        opacity={canResendCode ? 1 : 0.4}
                        disabled={!canResendCode}
                        onClick={resendCode}
                    >
                        Resend code
                    </Anchor>
                </Text>
            </Group>
        </>
    )
}
