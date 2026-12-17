import { useCallback, useMemo, useState } from 'react'
import { useMutation, useQuery } from '@/common'
import { reportMutationError } from '@/components/errors'
import { showUploadFailed, showUploadSucceeded } from '@/components/study/upload-notifications'
import { queryKeys } from '@/lib/query-keys'
import {
    ACCEPTED_FILE_FORMATS_TEXT,
    hasAcceptedExtension,
    MAX_UPLOAD_FILE_BYTES,
    MAX_UPLOAD_FILE_TEXT,
} from '@/lib/types'
import { sanitizeFileName } from '@/lib/utils'
import {
    deleteFusionSourceFileAction,
    listFusionSourceFilesAction,
    uploadFusionSourceFileAction,
} from '@/server/actions/fusion-code.actions'

// The study's own table asks before replacing a file; here an existing one has to be deleted first.
export const uploadRefusalOf = (file: File, existingNames: string[]) => {
    if (!hasAcceptedExtension(file.name)) return ACCEPTED_FILE_FORMATS_TEXT
    if (file.size > MAX_UPLOAD_FILE_BYTES) return MAX_UPLOAD_FILE_TEXT
    if (existingNames.includes(sanitizeFileName(file.name))) {
        return 'A file with this name already exists. Delete it first to replace it.'
    }
    return null
}

const UPLOAD_RETRY_MESSAGE = 'Check your connection and try again.'

type ListedSource =
    Awaited<ReturnType<typeof listFusionSourceFilesAction>> extends infer R
        ? R extends { sources: Array<infer S> }
            ? S
            : never
        : never

// The main file is kept on the page until submit: a lone file is the main file, then the one
// submitted last time, and otherwise the researcher has to pick.
export const mainFileOf = (source: ListedSource, chosen: string | undefined) => {
    const names = source.files.map((file) => file.name)
    if (chosen && names.includes(chosen)) return chosen
    if (names.length === 1) return names[0]
    if (source.submittedMainFileName && names.includes(source.submittedMainFileName)) {
        return source.submittedMainFileName
    }
    return ''
}

export const disabledReasonOf = (sources: Array<{ name: string; files: unknown[]; mainFile: string }>) => {
    const withoutFiles = sources.find((source) => source.files.length === 0)
    if (withoutFiles) return `Add the code that will run at ${withoutFiles.name}`
    const withoutMain = sources.find((source) => source.mainFile === '')
    if (withoutMain) return `Select a main file for ${withoutMain.name}`
    return null
}

type UseFusionSourceCodeOptions = {
    studyId: string
    isFusion: boolean
    /** Only these sources, for a resubmission that not every Data Partner asked for. */
    onlySlugs?: string[]
}

/** The code of a fusion study's source organizations, one folder of the workspace each. */
export function useFusionSourceCode({ studyId, isFusion, onlySlugs }: UseFusionSourceCodeOptions) {
    const [chosenMainFiles, setChosenMainFiles] = useState<Record<string, string>>({})

    const { data, isLoading } = useQuery({
        queryKey: queryKeys.fusionSourceFiles(studyId),
        queryFn: () => listFusionSourceFilesAction({ studyId }),
        enabled: isFusion,
        // Files written in the IDE appear here without a reload, as the study's own do.
        refetchInterval: isFusion ? 15000 : false,
    })

    const sources = useMemo(
        () =>
            (data?.sources ?? [])
                .filter((source) => !onlySlugs || onlySlugs.includes(source.slug))
                .map((source) => ({
                    ...source,
                    mainFile: mainFileOf(source, chosenMainFiles[source.slug]),
                })),
        [data, chosenMainFiles, onlySlugs],
    )

    const selectMainFile = useCallback(
        (orgSlug: string, fileName: string) => setChosenMainFiles((chosen) => ({ ...chosen, [orgSlug]: fileName })),
        [],
    )

    const uploadMutation = useMutation({
        mutationFn: async ({ orgSlug, files }: { orgSlug: string; files: File[] }) => {
            const existingNames =
                sources.find((source) => source.slug === orgSlug)?.files.map((existing) => existing.name) ?? []
            for (const file of files) {
                const refusal = uploadRefusalOf(file, existingNames)
                if (refusal) {
                    showUploadFailed(file.name, refusal)
                    continue
                }
                const result = await uploadFusionSourceFileAction({ studyId, orgSlug, file })
                if ('error' in result) {
                    showUploadFailed(file.name, UPLOAD_RETRY_MESSAGE)
                    continue
                }
                showUploadSucceeded(file.name)
            }
        },
        invalidates: () => [queryKeys.fusionSourceFiles(studyId)],
        onError: reportMutationError('Failed to upload files'),
    })

    const deleteMutation = useMutation({
        mutationFn: (args: { orgSlug: string; fileName: string }) => deleteFusionSourceFileAction({ studyId, ...args }),
        invalidates: () => [queryKeys.fusionSourceFiles(studyId)],
        onError: reportMutationError('Failed to delete file'),
    })

    const uploadFiles = useCallback(
        (orgSlug: string, files: File[]) => uploadMutation.mutate({ orgSlug, files }),
        [uploadMutation],
    )
    const removeFile = useCallback(
        (orgSlug: string, fileName: string) => deleteMutation.mutate({ orgSlug, fileName }),
        [deleteMutation],
    )

    return {
        isFusion,
        isLoading: isFusion && isLoading,
        sources,
        selectMainFile,
        uploadFiles,
        removeFile,
        isUploading: uploadMutation.isPending,
        isDeleting: deleteMutation.isPending,
        /** What submit sends for every source; empty for an ordinary study. */
        submission: sources.map((source) => ({
            orgSlug: source.slug,
            mainFileName: source.mainFile,
            fileNames: source.files.map((file) => file.name),
        })),
        /** Why a submit would be refused on the sources' account, or null. */
        disabledReason: isFusion && !isLoading ? disabledReasonOf(sources) : null,
    }
}

export type FusionSourceCode = ReturnType<typeof useFusionSourceCode>
