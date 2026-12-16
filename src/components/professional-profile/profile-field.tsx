'use client'

import { Box, Group, TextInput } from '@mantine/core'
import { InputError } from '@/components/errors'
import { FormFieldLabel } from '@/components/form-field-label'
import { countCharacters } from '@/lib/field-limits'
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

export function ProfileTextField({ form, path, label, required, max, placeholder, readOnly }: ProfileTextFieldProps) {
    const inputProps = form.getInputProps(path)
    // Derived while typing: the stored error is cleared by every change.
    const isOverLimit = max !== undefined && countCharacters(inputProps.value ?? '') > max
    const error = isOverLimit ? <InputError error={overProfileLimitError(max)} /> : inputProps.error

    return (
        <Group align="flex-start" wrap="nowrap" gap="md">
            <Box w={240} pt="xxs" flex="none">
                <FormFieldLabel label={label} required={required} inputId={profileFieldId(path)} />
            </Box>
            <TextInput
                flex={1}
                id={profileFieldId(path)}
                placeholder={placeholder}
                readOnly={readOnly}
                {...inputProps}
                error={error}
            />
        </Group>
    )
}
