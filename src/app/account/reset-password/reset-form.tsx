'use client'

import { errorToString } from '@/lib/errors'
import { useSignIn } from '@clerk/nextjs'
import { useForm, useMutation } from '@/common'
import { isEmail } from '@mantine/form'
import { throwOnClerkError } from '@/app/account/signin/logic'
import { ResetFormValues, ResetFormView } from './reset-form-view'
import type { ResetAttempt } from './use-pending-reset'

interface ResetFormProps {
    onCompleteAction: (attempt: ResetAttempt) => void
}

export function ResetForm({ onCompleteAction }: ResetFormProps) {
    const { signIn } = useSignIn()

    const emailForm = useForm<ResetFormValues>({
        initialValues: {
            email: '',
        },
        validate: {
            email: isEmail('Invalid email'),
        },
    })

    const { isPending, mutate: onSubmitEmail } = useMutation({
        async mutationFn(form: ResetFormValues) {
            await throwOnClerkError(signIn.create({ identifier: form.email }))
            await throwOnClerkError(signIn.resetPasswordEmailCode.sendCode())
            return signIn.id ? { identifier: form.email, attemptId: signIn.id } : null
        },
        onError(error: unknown) {
            // Clerk reporting email-not-found must not confirm whether an address is registered.
            const message = errorToString(error)
            if (message.includes('find your account')) {
                onCompleteAction({ identifier: null, attemptId: null })
                return
            }
            emailForm.setErrors({ email: message })
        },
        onSuccess(attempt: ResetAttempt | null) {
            if (attempt) {
                onCompleteAction(attempt)
            } else {
                emailForm.setErrors({
                    email: 'An unknown error occurred, please try again later.',
                })
            }
        },
    })

    return (
        <ResetFormView
            form={emailForm}
            onSubmit={emailForm.onSubmit((values) => onSubmitEmail(values))}
            isPending={isPending}
        />
    )
}
