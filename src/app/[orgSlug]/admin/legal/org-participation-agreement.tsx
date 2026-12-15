'use client'

import { useQuery, type FC } from '@/common'
import { formatDayString } from '@/lib/dates'
import type { ActionSuccessType } from '@/lib/types'
import { legalDocumentTypeLabels, type ParticipationAgreementType } from '@/schema/legal-document'
import { fetchOrgParticipationAgreementAction } from '@/server/actions/org-legal.actions'
import { ErrorAlert } from '@/components/errors'
import { LegalPanel } from '@/components/legal/legal-panel'
import { LegalDocumentPdfLink } from '@/components/legal/pdf-link'
import { LoadingMessage } from '@/components/loading'
import { Divider, Stack, Text } from '@mantine/core'
import { queryKeys } from '@/lib/query-keys'

type Agreement = NonNullable<ActionSuccessType<typeof fetchOrgParticipationAgreementAction>['agreement']>

const AgreementDetails: FC<{ agreement: Agreement }> = ({ agreement }) => (
    <Stack gap="xs" align="flex-start">
        <Text>Effective on: {formatDayString(agreement.signedAt)}</Text>
        <LegalDocumentPdfLink versionId={agreement.versionId} />
    </Stack>
)

const EmptyState: FC<{ label: string }> = ({ label }) => (
    <Stack gap="xxs">
        <Text>No {label} yet.</Text>
        <Text c="dimmed">It will appear here once SafeInsights has countersigned it.</Text>
    </Stack>
)

// isError first: a refused read leaves data undefined, and falling through would claim nothing is
// on file.
const AgreementBody: FC<{
    isLoading: boolean
    isError: boolean
    error: unknown
    agreement: Agreement | null | undefined
    label: string
}> = ({ isLoading, isError, error, agreement, label }) => {
    if (isError) return <ErrorAlert error={error} />
    if (isLoading) return <LoadingMessage message="Loading..." />
    if (!agreement) return <EmptyState label={label} />

    return <AgreementDetails agreement={agreement} />
}

export const OrgParticipationAgreement: FC<{ orgSlug: string; type: ParticipationAgreementType }> = ({
    orgSlug,
    type,
}) => {
    const { data, isLoading, isError, error } = useQuery({
        queryKey: queryKeys.legal.orgParticipationAgreement(orgSlug),
        queryFn: () => fetchOrgParticipationAgreementAction({ orgSlug }),
    })

    const label = legalDocumentTypeLabels[type]

    return (
        <LegalPanel title={label}>
            <Divider mb="lg" />
            <AgreementBody
                isLoading={isLoading}
                isError={isError}
                error={error}
                agreement={data?.agreement}
                label={label}
            />
        </LegalPanel>
    )
}
