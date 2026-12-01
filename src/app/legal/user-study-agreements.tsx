'use client'

import type { FC } from '@/common'
import type { ActionSuccessType } from '@/lib/types'
import { legalDocumentQueryKeys, legalDocumentTypeLabels, type UserStudyAgreementSort } from '@/schema/legal-document'
import { fetchUserStudyAgreementsAction } from '@/server/actions/user-legal.actions'
import type { DataTableColumn } from 'mantine-datatable'
import {
    agreementDateColumns,
    AgreementsPanel,
    clampedColumn,
    studyTitleColumn,
    TruncatedHeader,
    TruncatedNameCell,
} from '@/components/legal/agreements-table'
import { testStudyDateCell } from '@/components/study/test-study-label'
import { Routes } from '@/lib/routes'

type StudyAgreement = ActionSuccessType<typeof fetchUserStudyAgreementsAction>[number]

const studyHref = ({ isResearcher, fromOrgSlug, toOrgSlug, studyId }: StudyAgreement) =>
    isResearcher
        ? Routes.studyView({ orgSlug: fromOrgSlug, studyId })
        : Routes.studyReview({ orgSlug: toOrgSlug, studyId })

// The header is clamped too: otherwise the wider "From" label gives From more room than To.
const partyColumn = (accessor: 'fromName' | 'toName', title: string) =>
    clampedColumn<StudyAgreement>('32.5%', {
        accessor,
        title,
        titleStyle: { maxWidth: 0 },
        render: (row) => <TruncatedNameCell name={row[accessor]} />,
    })

const columns: DataTableColumn<StudyAgreement>[] = [
    clampedColumn<StudyAgreement>(96, {
        accessor: 'studyId',
        title: <TruncatedHeader label="Study ID" />,
        sortable: true,
        render: ({ studyId }) => <TruncatedNameCell name={studyId} />,
    }),
    // Low enough that the title sits at its floor at 1280 and 1440, so From and To get the rest.
    studyTitleColumn<StudyAgreement>(studyHref, '20%'),
    partyColumn('fromName', 'From'),
    partyColumn('toName', 'To'),
    ...agreementDateColumns<StudyAgreement>(testStudyDateCell),
]

const SORTING = {
    sortableColumns: ['studyId', 'studyTitle'] as const,
    // Study ids are v7 uuids, so descending puts the newest study first.
    defaultSort: { columnAccessor: 'studyId', direction: 'desc' } satisfies UserStudyAgreementSort,
}

export const UserStudyAgreements: FC = () => (
    <AgreementsPanel
        label={legalDocumentTypeLabels.SLA}
        idAccessor="studyId"
        columns={columns}
        sorting={SORTING}
        queryKey={legalDocumentQueryKeys.userStudyAgreements}
        queryFn={(sort) => fetchUserStudyAgreementsAction({ sort })}
    />
)
