'use client'

import { FC, type ReactNode } from 'react'
import { LostKeyPopover } from '@/components/study/lost-key-popover'
import { SecurityKeyInput } from '@/components/study/security-key-input'
import { SecurityKeyViewButton } from '@/components/study/security-key-view-button'
import { useSecurityKeyForm } from '@/components/study/use-security-key-form'
import type { JobFileInfo } from '@/lib/types'

interface SecurityKeyFieldsProps {
    job: { id: string }
    type: 'researcher' | 'reviewer'
    onDecrypted: (files: JobFileInfo[]) => void
    onKeyAccepted?: (privateKey: string) => void
    buttonLabel?: string
    /** A visible label, for a page that shows several key fields at once. */
    label?: ReactNode
    autoFocus?: boolean
    withLostKeyHelp?: boolean
    value?: string
    onValueChange?: (value: string) => void
    validateOnBlur?: boolean
}

// The key entry shared by every key card; each card renders its own header above it.
export const SecurityKeyFields: FC<SecurityKeyFieldsProps> = ({
    job,
    type,
    onDecrypted,
    onKeyAccepted,
    buttonLabel,
    label,
    autoFocus = true,
    withLostKeyHelp = true,
    value: heldValue,
    onValueChange,
    validateOnBlur,
}) => {
    const { value, handleChange, handleBlur, error, isDecrypting, isLoadingFiles, inputRef, handleSubmit } =
        useSecurityKeyForm({
            job,
            type,
            onDecrypted,
            onKeyAccepted,
            value: heldValue,
            onValueChange,
            validateOnBlur,
        })

    return (
        <>
            <SecurityKeyInput
                ref={inputRef}
                label={label}
                autoFocus={autoFocus}
                placeholder="Enter your security key"
                value={value}
                onChange={(event) => handleChange(event.currentTarget.value)}
                onBlur={handleBlur}
                reservesErrorRow={validateOnBlur}
                error={error}
                disabled={isDecrypting}
            />
            <SecurityKeyViewButton
                isDecrypting={isDecrypting}
                isLoading={isLoadingFiles}
                idleLabel={buttonLabel}
                onClick={handleSubmit}
            />
            <LostKeyPopover isVisible={withLostKeyHelp} />
        </>
    )
}
