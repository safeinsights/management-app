import { useField } from '@mantine/form'
import { REVIEW_SELECT_OPTION_ERROR } from '@/lib/proposal-review'
import type { Decision } from '@/lib/review-decision'

// `useField` rather than plain state so an untouched radio group raises a visible error instead of
// only disabling Submit (OTTER-647).
export function useReviewDecision<D extends Decision = Decision>() {
    // No `validateOnBlur`: Mantine reads it only from `useField`'s own `getInputProps`, which this
    // hook does not use; consumers wire blur through the exposed `onBlur` instead.
    const field = useField<D | null>({
        initialValue: null,
        validate: (value) => (value === null ? REVIEW_SELECT_OPTION_ERROR : null),
    })

    return {
        selected: field.getValue(),
        onSelect: (next: D) => field.setValue(next),
        restore: (next: D | null) => field.setValue(next),
        onBlur: field.validate,
        error: field.error,
    }
}
