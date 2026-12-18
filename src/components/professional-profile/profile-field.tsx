'use client'

import { Box, Group, TextInput } from '@mantine/core'
import { FieldErrorBox, nativeFieldProps } from '@/components/form-field'
import { FormFieldLabel } from '@/components/form-field-label'
import { countCharacters, liveLimitError } from '@/lib/field-limits'
import { overProfileLimitError } from '@/schema/researcher-profile'
import type { ProfileForm } from './use-profile-form'
import { profileFieldId } from './use-profile-list'

interface ProfileTextFieldProps {
    form: ProfileForm['form']
    path: string
    label: string
    required?: boolean
    max?: number
    placeholder?: string
    readOnly: boolean
}

export function ProfileTextField({
    form,
    path,
    label,
    required,
    max = Infinity,
    placeholder,
    readOnly,
}: ProfileTextFieldProps) {
    const inputId = profileFieldId(path)
    const inputProps = form.getInputProps(path)
    const isOverLimit = countCharacters(inputProps.value ?? '') > max
    const error = liveLimitError(isOverLimit, overProfileLimitError(max), form.errors[path])

    return (
        <Group align="flex-start" wrap="nowrap" gap="md">
            <Box w={240} pt="xxs" flex="none">
                <FormFieldLabel label={label} required={required} inputId={inputId} />
            </Box>
            <Box flex={1}>
                <TextInput
                    id={inputId}
                    placeholder={placeholder}
                    readOnly={readOnly}
                    {...inputProps}
                    {...nativeFieldProps(error, { required })}
                />
                <FieldErrorBox fieldId={inputId} error={error} isLive reservesLine />
            </Box>
        </Group>
    )
}
