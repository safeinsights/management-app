'use client'

import { useEffect, useRef } from 'react'
import { useForm, useMutation, useState, z, zodResolver } from '@/common'
import { errorToString, isClerkApiError } from '@/lib/errors'
import { onUserResetPWAction } from '@/server/actions/user.actions'
import { useSignIn } from '@clerk/nextjs'
import type { SignInFutureResource } from '@clerk/nextjs/types'
import { throwOnClerkError } from '@/app/account/signin/logic'
import { useCompleteSignIn } from '@/app/account/signin/use-complete-sign-in'
import { PASSWORD_REQUIREMENTS, usePasswordRequirements } from './password-requirements'

const RESEND_COOLDOWN_MS = 30000
const INCORRECT_CODE_MESSAGE = 'Incorrect verification code. Please try again.'
const EXPIRED_ATTEMPT_MESSAGE = 'This reset has expired. Please resend the verification code.'

// An unknown email has no attempt: the code screen still shows so it cannot confirm an account.
export type ResetAttempt = { identifier: string; attemptId: string } | { identifier: null; attemptId: null }

class ResetAttemptError extends Error {}

const isUsingPhoneMFA = (signIn: Pick<SignInFutureResource, 'supportedSecondFactors'>) =>
    Boolean(
        signIn.supportedSecondFactors?.find((sf) => sf.strategy == 'phone_code') &&
        !signIn.supportedSecondFactors?.find((sf) => sf.strategy == 'totp'),
    )

const sendPhoneCodeIfOnlyFactor = async (signIn: SignInFutureResource) => {
    if (isUsingPhoneMFA(signIn)) {
        await throwOnClerkError(signIn.mfa.sendPhoneCode())
    }
}

const verificationFormSchema = z
    .object({
        code: z.string().min(1, 'Verification code is required'),
        password: (() => {
            let schema = z.string().max(64)
            PASSWORD_REQUIREMENTS.forEach((req) => {
                schema = schema.regex(req.re, req.message)
            })
            return schema
        })(),
        confirmPassword: z.string(),
    })
    .superRefine(({ confirmPassword, password }, ctx) => {
        if (confirmPassword !== password) {
            ctx.addIssue({
                code: 'custom',
                message: 'Passwords do not match. Please re-enter them.',
                path: ['confirmPassword'],
            })
        }
    })

type VerificationFormValues = z.infer<typeof verificationFormSchema>

export function usePendingReset({ identifier, attemptId }: ResetAttempt) {
    const { signIn } = useSignIn()
    // The signals sign-in is one attempt for the whole app, so this form checks it still holds its own.
    const attemptIdRef = useRef<string | null>(attemptId)
    const verifiedAttemptIdRef = useRef<string | null>(null)
    const passwordSetAttemptIdRef = useRef<string | null>(null)
    const [needsMFA, setNeedsMFA] = useState(false)
    const completeSignIn = useCompleteSignIn()
    const [verificationError, setVerificationError] = useState<string | null>(null)
    const [canResend, setCanResend] = useState(true)

    const verificationForm = useForm<VerificationFormValues>({
        validate: zodResolver(verificationFormSchema),
        validateInputOnBlur: true,
        validateInputOnChange: ['password'],
        initialValues: {
            code: '',
            password: '',
            confirmPassword: '',
        },
    })

    const { isPending, mutate: onSubmitVerification } = useMutation({
        async mutationFn(form: VerificationFormValues) {
            setVerificationError(null)
            const currentAttemptId = attemptIdRef.current

            if (!currentAttemptId) throw new ResetAttemptError(INCORRECT_CODE_MESSAGE)
            if (signIn.id !== currentAttemptId) throw new ResetAttemptError(EXPIRED_ATTEMPT_MESSAGE)
            // A retry after a rejected password: this attempt already spent its code.
            if (verifiedAttemptIdRef.current !== currentAttemptId) {
                await throwOnClerkError(signIn.resetPasswordEmailCode.verifyCode({ code: form.code }))
                verifiedAttemptIdRef.current = currentAttemptId
            }
            // A retry after the session or SMS step failed: the new password is already set.
            if (passwordSetAttemptIdRef.current !== currentAttemptId) {
                // Another flow can replace the shared attempt while the code is verified.
                if (signIn.id !== currentAttemptId) throw new ResetAttemptError(EXPIRED_ATTEMPT_MESSAGE)
                // Clerk defaults this to true; the legacy reset left other sessions signed in.
                await throwOnClerkError(
                    signIn.resetPasswordEmailCode.submitPassword({
                        password: form.password,
                        signOutOfOtherSessions: false,
                    }),
                )
                passwordSetAttemptIdRef.current = currentAttemptId
            }
            return signIn.status
        },
        onError(error: unknown) {
            if (error instanceof ResetAttemptError) {
                setVerificationError(error.message)
                return
            }

            if (!isClerkApiError(error)) {
                verificationForm.setErrors({
                    code: errorToString(error),
                })
                return
            }

            const clerkErr = error.errors[0]

            if (clerkErr.code === 'form_code_incorrect') {
                setVerificationError(INCORRECT_CODE_MESSAGE)
                return
            }

            verificationForm.setErrors({
                form: error as unknown as string,
            })
        },
        async onSuccess(status: string) {
            if (status == 'complete') {
                await throwOnClerkError(signIn.finalize())
                await onUserResetPWAction()
                // A reset hands back a live session, so the same post-sign-in sequence applies.
                await completeSignIn()
            } else if (status == 'needs_second_factor') {
                await sendPhoneCodeIfOnlyFactor(signIn)
                setNeedsMFA(true)
            } else {
                verificationForm.setErrors({
                    password: 'An unknown error occurred, please try again later.',
                })
            }
        },
    })

    const { mutate: resendCode, isPending: isResending } = useMutation({
        mutationFn: async () => {
            // Behaves like a real resend, so the screen cannot confirm whether an account exists.
            if (!identifier) return

            // A fresh attempt, as the original one may have expired or already spent its code.
            await throwOnClerkError(signIn.create({ identifier }))
            await throwOnClerkError(signIn.resetPasswordEmailCode.sendCode())
            attemptIdRef.current = signIn.id ?? null
            verifiedAttemptIdRef.current = null
            passwordSetAttemptIdRef.current = null
        },
        onError: (error: unknown) => {
            verificationForm.setFieldError('code', errorToString(error))
        },
        onSuccess: () => {
            setCanResend(false)
        },
    })

    useEffect(() => {
        if (canResend) return
        const timer = setTimeout(() => setCanResend(true), RESEND_COOLDOWN_MS)
        return () => clearTimeout(timer)
    }, [canResend])

    const [passwordTouched, setPasswordTouched] = useState(false)
    const { requirementsDescription } = usePasswordRequirements(verificationForm.values.password, passwordTouched)

    return {
        needsMFA,
        verificationForm,
        verificationError,
        canResend,
        isPending,
        isResending,
        requirementsDescription,
        onSubmitVerification,
        resendCode: () => resendCode(),
        markPasswordTouched: () => setPasswordTouched(true),
    }
}
