'use client'

import { FC, type FocusEventHandler, type ReactNode, useEffect, useRef, useState } from 'react'
import { MultiSelect } from '@mantine/core'
import { CaretUpDownIcon } from '@phosphor-icons/react'
import { captureError } from '@/components/errors'
import { useOrgDataSources } from '@/hooks/use-org-data-sources'
import { isPermissionDenied, isStaleDeploymentError } from '@/lib/errors'

// Mirrors Mantine's form contract so call sites can spread `form.getInputProps('datasets')`.
interface DatasetMultiSelectProps {
    id: string
    value: string[]
    onChange: (value: string[]) => void
    onBlur?: FocusEventHandler<HTMLInputElement>
    error?: ReactNode
    /** Set when a surrounding `FormField` renders the error message, to avoid rendering it twice. */
    suppressOwnError?: boolean
    required?: boolean
    /** Pass `''` for a field with no placeholder text; the control itself stays visible. */
    placeholder?: string
    disabled?: boolean
    /** Set while the caller's saved value is still on its way, so a stale one is never shown as saved. */
    isAwaitingValue?: boolean
    orgSlug?: string
}

// A falsy placeholder collapses this non-searchable MultiSelect's inner field, which carries the
// DOM id, to a 1px invisible box. A single space is truthy for Mantine and renders as nothing.
const BLANK_PLACEHOLDER = ' '

const NO_DATASETS: string[] = []

export const DATASETS_LOAD_ERROR = 'Datasets could not be loaded. Reload the page and try again.'

// The field's message when the dataset list failed to load, for the caller that renders the error.
export const useDatasetsLoadError = (orgSlug?: string) => {
    const { loadError } = useOrgDataSources(orgSlug)
    const [reference, setReference] = useState<string>()
    const hasCapturedRef = useRef(false)

    useEffect(() => {
        // Once per mount: each failed refetch brings a new error object, and the reference shown
        // must not change under the reader. The query cache already captures a stale deployment
        // and shows its reload notice; Action already logs a refusal (OTTER-878).
        const isReportedElsewhere = isStaleDeploymentError(loadError) || isPermissionDenied(loadError)
        if (!loadError || hasCapturedRef.current || isReportedElsewhere) return
        hasCapturedRef.current = true
        setReference(captureError(loadError))
    }, [loadError])

    if (!loadError) return undefined
    return reference ? `${DATASETS_LOAD_ERROR} Reference: ${reference}` : DATASETS_LOAD_ERROR
}

interface DatasetMultiSelectState {
    value: string[]
    placeholder: string
    disabled: boolean
    isAwaitingValue: boolean
    orgSlug?: string
}

const useDatasetMultiSelect = ({ value, placeholder, disabled, isAwaitingValue, orgSlug }: DatasetMultiSelectState) => {
    const { options, isLoading, loadError } = useOrgDataSources(orgSlug)
    // Without the options Mantine labels a saved value with its raw ID, whether they are still
    // loading or never arrived (OTTER-858, OTTER-1066).
    const isUnavailable = isLoading || isAwaitingValue || !!loadError
    const shownValue = isUnavailable ? NO_DATASETS : value

    // Only while empty: with pills present Mantine hides the field and the pills box takes over
    // as the click target.
    const fieldPlaceholder = shownValue.length === 0 ? placeholder || BLANK_PLACEHOLDER : undefined

    return { options, shownValue, fieldPlaceholder, isDisabled: disabled || isUnavailable }
}

export const DatasetMultiSelect: FC<DatasetMultiSelectProps> = ({
    id,
    value,
    onChange,
    onBlur,
    error,
    suppressOwnError = false,
    required = false,
    placeholder = 'Select dataset(s) of interest',
    disabled = false,
    isAwaitingValue = false,
    orgSlug,
}) => {
    const { options, shownValue, fieldPlaceholder, isDisabled } = useDatasetMultiSelect({
        value,
        placeholder,
        disabled,
        isAwaitingValue,
        orgSlug,
    })

    return (
        <MultiSelect
            id={id}
            data={options}
            value={shownValue}
            onChange={onChange}
            onBlur={onBlur}
            error={error}
            // Truthy only so the inner wrapper folds the description id into `describedBy`; the
            // surrounding FormField renders the visible text (OTTER-647).
            description={suppressOwnError ? true : undefined}
            aria-required={required || undefined}
            inputWrapperOrder={suppressOwnError ? ['input'] : undefined}
            placeholder={fieldPlaceholder}
            disabled={isDisabled}
            searchable={false}
            rightSection={<CaretUpDownIcon size={18} />}
            rightSectionPointerEvents="none"
        />
    )
}
