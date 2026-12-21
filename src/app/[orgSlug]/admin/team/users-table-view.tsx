'use client'

import type { ReactNode } from 'react'
import { Flex, Text } from '@mantine/core'
import { DataTable } from 'mantine-datatable'
import dayjs from 'dayjs'
import { SORT_ICONS } from '@/components/data-table-sort-icons'
import { InfoIcon } from '@/components/icons'
import { InfoTooltip } from '@/components/tooltip'
import { UserAvatar } from '@/components/user-avatar'
import type { OrgUserReturn } from '@/server/actions/org.actions'
import { semanticColor } from '@/theme/tokens'

// Presentational only: the container injects the per-row permission mutation via
// `renderPermission`.

type User = OrgUserReturn

export type TeamSort = { columnAccessor: string; direction: 'asc' | 'desc' }

const PermissionHeader = (
    <Flex align="center">
        <span>Permission</span>
        <InfoTooltip
            events={{ hover: true, focus: true, touch: true }}
            label={
                <Flex direction="column">
                    <Text w="b" mb="xs">
                        Shows someone’s permissions within the organization:
                    </Text>
                    <Text>
                        <b>Contributor</b> – full access within their role; no admin privileges
                    </Text>
                    <Text>
                        <b>Administrator</b> – manages team-level settings and contributors
                    </Text>
                </Flex>
            }
        >
            <InfoIcon aria-label="About permissions" />
        </InfoTooltip>
    </Flex>
)

const FullNameCell: React.FC<{ user: User }> = ({ user }) => (
    <Flex align="center" gap="lg">
        <UserAvatar user={user} />
        <Flex direction="column">
            <Text c={semanticColor('text.primary')}>{user.fullName}</Text>
            <Text size="sm" c={semanticColor('text.secondary')}>
                {user.email}
            </Text>
        </Flex>
    </Flex>
)

export type UsersTableViewProps = {
    users?: User[]
    sort: TeamSort
    onSortChange: (sort: TeamSort) => void
    fetching?: boolean
    renderPermission: (user: User) => ReactNode
}

export function UsersTableView({ users, sort, onSortChange, fetching, renderPermission }: UsersTableViewProps) {
    return (
        <DataTable
            sortStatus={sort}
            minHeight={100}
            rowBackgroundColor={() => 'white'}
            onSortStatusChange={onSortChange}
            sortIcons={SORT_ICONS}
            columns={[
                {
                    title: 'Full Name',
                    accessor: 'fullName',
                    sortable: true,
                    render: (user: User) => <FullNameCell user={user} />,
                },
                {
                    title: PermissionHeader,
                    accessor: 'permission',
                    render: (user: User) => renderPermission(user),
                },
                {
                    accessor: 'latestActivityAt',
                    title: 'Last active',
                    textAlign: 'left',
                    render: (user: User) =>
                        user.latestActivityAt
                            ? dayjs(user.latestActivityAt).format('MMM DD, YYYY h:mma')
                            : 'no activity',
                },
            ]}
            fetching={fetching}
            records={users}
        />
    )
}
