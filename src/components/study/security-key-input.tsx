import { Textarea, type TextareaProps } from '@mantine/core'
import { forwardRef } from 'react'

import { ERROR_LINE_MIN_HEIGHT, InputError } from '@/components/errors'
import { resizableTextareaProps } from '@/components/textarea-resize'
import { INPUT_ERROR_OFFSET } from '@/theme'

// The row Mantine adds under the input with an error: the theme's error offset plus one line.
const ERROR_ROW_HEIGHT = `calc(${INPUT_ERROR_OFFSET} + ${ERROR_LINE_MIN_HEIGHT})`

type SecurityKeyInputProps = Omit<TextareaProps, 'autoComplete' | 'aria-required' | 'aria-label'> & {
    /** Holds the error row open, so an error raised on blur cannot move the control under a click. */
    reservesErrorRow?: boolean
}

export const SecurityKeyInput = forwardRef<HTMLTextAreaElement, SecurityKeyInputProps>(
    ({ error, disabled, label, reservesErrorRow, ...props }, ref) => (
        <Textarea
            ref={ref}
            autoComplete="off"
            aria-required
            // Cards that draw their own "Security key" heading pass no label, but the field still needs a name.
            aria-label={label ? undefined : 'Security key'}
            label={label}
            disabled={disabled}
            error={
                error ? (
                    <span role="alert">
                        <InputError error={error} />
                    </span>
                ) : undefined
            }
            {...resizableTextareaProps()}
            w="75%"
            pb={reservesErrorRow && !error ? ERROR_ROW_HEIGHT : undefined}
            {...props}
        />
    ),
)

SecurityKeyInput.displayName = 'SecurityKeyInput'
