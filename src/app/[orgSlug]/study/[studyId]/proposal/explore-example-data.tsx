'use client'

import { type FC } from 'react'
import { Skeleton, Stack, Text } from '@mantine/core'
import { useQuery } from '@/common'
import { queryKeys } from '@/lib/query-keys'
import { useIDEFiles } from '@/hooks/use-ide-files'
import { StatusAlert } from '@/components/study/status-alert'
import { SubmitCodeFaq } from '@/components/study/submit-code-faq'
import { YourFilesSection } from '@/components/study/your-files-section'
import { ensureStarterCodePreloadAction } from '@/server/actions/workspaces.actions'
import { fontWeight } from '@/theme/tokens'

/**
 * Copies the Data Partner's template into the workspace before the table first loads, as /code does
 * on the server, but only once the tab opens. A query, not a mutation fired from an effect: the copy
 * is idempotent, and a remount in development detached the mutation's result, stranding the files.
 */
function useStarterCodePreload(studyId: string) {
    const { isPending } = useQuery({
        queryKey: queryKeys.starterCodePreload(studyId),
        queryFn: () => ensureStarterCodePreloadAction({ studyId }),
        staleTime: Infinity,
        // A write, so off the global poll and the study key prefix: a refetch would bring back a
        // template emptied out in the IDE.
        refetchInterval: false,
        // Best-effort like /code: a failed copy still shows the files, straight away.
        retry: false,
    })

    return { isSettled: !isPending }
}

type ExploreFilesProps = { studyId: string; dataPartnerName: string }

const ExploreFilesSection: FC<ExploreFilesProps> = ({ studyId, dataPartnerName }) => {
    const ide = useIDEFiles({ studyId })

    return <YourFilesSection ide={ide} dataPartnerName={dataPartnerName} layout="explore" />
}

const ExploreFiles: FC<ExploreFilesProps> = ({ studyId, dataPartnerName }) => {
    const { isSettled } = useStarterCodePreload(studyId)
    if (!isSettled) return <Skeleton height={240} radius="md" />

    return <ExploreFilesSection studyId={studyId} dataPartnerName={dataPartnerName} />
}

type ExploreExampleDataProps = {
    /** False until the researcher first opens the tab: the FAQ records a view and the files poll. */
    isVisible: boolean
    studyId: string
    dataPartnerName: string
    isFaqFirstVisit: boolean
    videoDurationMinutes: number | null
}

export const ExploreExampleData: FC<ExploreExampleDataProps> = ({
    isVisible,
    studyId,
    dataPartnerName,
    isFaqFirstVisit,
    videoDurationMinutes,
}) => {
    if (!isVisible) return null

    return (
        <Stack gap="xxl">
            <Stack gap="lg">
                <Text>
                    {`Use ${dataPartnerName}'s example data to check whether the full dataset includes what the research question needs. Develop and test code here before submitting the proposal.`}
                </Text>
                <StatusAlert variant="informative">
                    <Text span inherit fw={fontWeight.semibold}>
                        Important:
                    </Text>{' '}
                    Outputs generated from example data are not valid for publication or research conclusions.
                </StatusAlert>
                <SubmitCodeFaq
                    context="explore"
                    dataPartnerName={dataPartnerName}
                    isFirstVisit={isFaqFirstVisit}
                    videoDurationMinutes={videoDurationMinutes}
                />
            </Stack>
            <ExploreFiles studyId={studyId} dataPartnerName={dataPartnerName} />
        </Stack>
    )
}
