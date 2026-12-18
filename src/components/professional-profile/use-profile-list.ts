'use client'

import { useEffect, useState } from 'react'
import type { UseFormReturnType } from '@mantine/form'
import type { ProfileValues } from '@/schema/researcher-profile'

type ProfileListName = 'affiliations' | 'researchWork'
export type ListEntry = ProfileValues[ProfileListName][number]

export const profileFieldId = (path: string) => `profile-${path}`

// `inline` is the lone entry shown as bare fields while the list has no table yet.
type OpenEntry = { index: number; mode: 'inline' | 'new' } | { index: number; mode: 'edit'; snapshot: ListEntry }

const isBlankEntry = (entry: ListEntry) => Object.values(entry).every((value) => !value.trim())

const initiallyOpen = (entries: ListEntry[]): OpenEntry | null =>
    entries.length === 1 && isBlankEntry(entries[0]) ? { index: 0, mode: 'inline' } : null

export function useProfileList<Name extends ProfileListName>(
    form: UseFormReturnType<ProfileValues>,
    name: Name,
    { empty, max = Infinity }: { empty: ProfileValues[Name][number]; max?: number },
) {
    const [open, setOpen] = useState(() => initiallyOpen(form.getValues()[name]))
    const entries = form.values[name]
    const current = (): ListEntry[] => form.getValues()[name]
    const fieldPaths = (index: number) => Object.keys(empty).map((field) => `${name}.${index}.${field}`)
    const firstFieldId = (index: number) => profileFieldId(fieldPaths(index)[0])
    const editButtonId = (index: number) => `profile-${name}-edit-${index}`
    const addLinkId = `profile-${name}-add`

    // Every action removes the control that had focus, so each names where focus goes next.
    const [focusTarget, setFocusTarget] = useState<{ id: string } | null>(null)
    useEffect(() => {
        if (focusTarget) document.getElementById(focusTarget.id)?.focus()
    }, [focusTarget])
    const focusOn = (id: string) => setFocusTarget({ id })

    // Run every field so each shows its own error, not just the first.
    const canClose = (index: number) => {
        if (isBlankEntry(current()[index])) return false
        const results = fieldPaths(index).map((path) => form.validateField(path).hasError)
        return !results.includes(true)
    }

    const addAnother = () => {
        if (open && !canClose(open.index)) return
        form.insertListItem(name, { ...empty } as never)
        setOpen({ index: current().length - 1, mode: 'new' })
        focusOn(firstFieldId(current().length - 1))
    }

    const commit = () => {
        if (!open || !canClose(open.index)) return
        setOpen(null)
        focusOn(editButtonId(open.index))
    }

    const cancel = () => {
        if (!open) return
        if (open.mode === 'new') {
            form.removeListItem(name, open.index)
            focusOn(addLinkId)
        }
        if (open.mode === 'edit') {
            form.setFieldValue(`${name}.${open.index}`, open.snapshot as never)
            fieldPaths(open.index).forEach((path) => form.clearFieldError(path))
            focusOn(editButtonId(open.index))
        }
        setOpen(null)
    }

    const edit = (index: number) => {
        setOpen({ index, mode: 'edit', snapshot: current()[index] })
        focusOn(firstFieldId(index))
    }

    const remove = (index: number) => {
        form.removeListItem(name, index)
        if (current().length > 0) {
            focusOn(editButtonId(Math.min(index, current().length - 1)))
            return
        }
        form.insertListItem(name, { ...empty } as never)
        setOpen({ index: 0, mode: 'inline' })
        focusOn(firstFieldId(0))
    }

    // An untouched new box is not an entry, so Save must not ask for its required fields.
    const dropBlankDraft = () => {
        if (open?.mode !== 'new' || !isBlankEntry(current()[open.index])) return
        form.removeListItem(name, open.index)
        setOpen(null)
    }

    // A Save error on a table row has no field to show it, so the first such row opens.
    const reveal = (errors: Record<string, unknown>) => {
        const invalid = current()
            .map((_, index) => index)
            .filter((index) => fieldPaths(index).some((path) => errors[path]))
        if (invalid.length === 0 || (open && invalid.includes(open.index))) return
        setOpen({ index: invalid[0], mode: 'edit', snapshot: current()[invalid[0]] })
    }

    const isInline = open?.mode === 'inline'
    const isOpenBlank = open !== null && isBlankEntry(entries[open.index])

    return {
        entries,
        addLinkId,
        editButtonId,
        open,
        isInline,
        isBoxOpen: open !== null && !isInline,
        isOpenBlank,
        canAddAnother: (open === null || isInline) && entries.length < max,
        addAnother,
        commit,
        cancel,
        edit,
        remove,
        dropBlankDraft,
        reveal,
        reset: (values: ProfileValues) => setOpen(initiallyOpen(values[name])),
    }
}

export type ProfileList<Entry extends ListEntry = ListEntry> = Omit<ReturnType<typeof useProfileList>, 'entries'> & {
    entries: Entry[]
}
