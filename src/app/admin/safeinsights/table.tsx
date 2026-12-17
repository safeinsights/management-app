'use client'

import { useMutation, useQuery } from '@/common'
import { SORT_ICONS } from '@/components/data-table-sort-icons'
import { reportMutationError } from '@/components/errors'
import { SuretyGuard } from '@/components/surety-guard'
import { showToast } from '@/components/toast-notifications'
import { InfoTooltip } from '@/components/tooltip'
import { Routes } from '@/lib/routes'
import { ActionSuccessType } from '@/lib/types'
import { setOrgFusionEnabledAction } from '@/server/actions/fusion-flags.actions'
import { deleteOrgAction, fetchAdminOrgsWithStatsAction } from '@/server/actions/org.actions'
import { ActionIcon, Box, Button, Flex, Group, Modal, Switch, Title } from '@mantine/core'
import { useDisclosure } from '@mantine/hooks'
import { UserListIcon } from '@phosphor-icons/react'
import { GearIcon, PencilIcon, TrashIcon, UsersIcon } from '@phosphor-icons/react/dist/ssr'
import { DataTable, type DataTableSortStatus } from 'mantine-datatable'
import { useRouter } from 'next/navigation'
import { FC, useMemo, useState } from 'react'
import * as R from 'remeda'
import { EditOrgForm } from './edit-org-form'
import { queryKeys } from '@/lib/query-keys'

type Org = ActionSuccessType<typeof fetchAdminOrgsWithStatsAction>[number]

export function OrgsAdminTable() {
    const { data = [], isFetching } = useQuery({
        queryKey: queryKeys.orgs(),
        queryFn: fetchAdminOrgsWithStatsAction,
    })
    const [sortStatus, setSortStatus] = useState<DataTableSortStatus<Org>>({
        columnAccessor: 'name',
        direction: 'asc',
    })
    const sortedMembers = useMemo(() => {
        const accessor = sortStatus.columnAccessor as keyof Org
        const newOrgs = R.sortBy(data as Org[], (org: Org) => org[accessor] as string | number | Date | boolean)
        return sortStatus.direction === 'desc' ? R.reverse(newOrgs) : newOrgs
    }, [data, sortStatus])

    return (
        <Flex direction={'column'}>
            <AddMember />
            <DataTable
                fetching={isFetching}
                pinLastColumn
                idAccessor="slug"
                noRecordsText="No organizations yet, add some using the button below"
                noRecordsIcon={<UsersIcon />}
                records={sortedMembers}
                sortStatus={sortStatus}
                onSortStatusChange={setSortStatus}
                sortIcons={SORT_ICONS}
                columns={[
                    { accessor: 'slug', sortable: true },
                    { accessor: 'name', sortable: true },
                    { accessor: 'email', sortable: true },
                    { accessor: 'totalUsers', title: '# Users', textAlign: 'center', sortable: true },
                    { accessor: 'totalStudies', title: '# Studies', textAlign: 'center', sortable: true },
                    { accessor: 'totalCodeEnvs', title: '# Code Envs', textAlign: 'center', sortable: true },
                    {
                        accessor: 'totalDataSources',
                        title: '# Data Sources',
                        textAlign: 'center',
                        sortable: true,
                    },
                    {
                        accessor: 'fusionEnabled',
                        title: 'Fusion',
                        textAlign: 'center',
                        render: (org) => <FusionToggle org={org} />,
                    },
                    {
                        accessor: 'actions',
                        width: 140,
                        textAlign: 'center',
                        title: <Box mr="xs">Edit</Box>,
                        render: (org) => <OrgRow org={org} />,
                    },
                ]}
            />
        </Flex>
    )
}

const AddMember: FC = () => {
    const [opened, { open, close }] = useDisclosure(false)

    return (
        <Flex justify={'space-between'} my="lg" align={'center'}>
            <Title order={1}>Organizations</Title>
            <Modal opened={opened} onClose={close} title="Add organization" closeOnClickOutside={false}>
                <EditOrgForm onCompleteAction={close} />
            </Modal>
            <Button onClick={open}>Add new organization</Button>
        </Flex>
    )
}

const isFusionEnabled = (org: Org) => (org.settings as { fusionEnabled?: boolean } | null)?.fusionEnabled === true

const FusionToggle: FC<{ org: Org }> = ({ org }) => {
    const { mutate: setFusionEnabled, isPending } = useMutation({
        mutationFn: setOrgFusionEnabledAction,
        invalidates: () => [queryKeys.orgs()],
        onError: reportMutationError('Failed to change the fusion setting'),
    })

    return (
        <Group justify="center">
            <Switch
                size="sm"
                aria-label={`Fusion enabled for ${org.name}`}
                checked={isFusionEnabled(org)}
                disabled={isPending}
                onChange={(event) => setFusionEnabled({ orgId: org.id, enabled: event.currentTarget.checked })}
            />
        </Group>
    )
}

const OrgRow: FC<{ org: Org }> = ({ org }) => {
    const router = useRouter()
    const [opened, { open, close }] = useDisclosure(false)

    const { mutate: deleteOrg } = useMutation({
        mutationFn: deleteOrgAction,
        invalidates: () => [queryKeys.orgs()],
        onSuccess: () => {
            showToast({ category: 'success', title: 'Success', message: `${org.name} was deleted` })
        },
        onError: reportMutationError('Failed to delete organization'),
    })

    return (
        <Group gap="xxs" justify="center" wrap="nowrap">
            <Modal opened={opened} onClose={close} title={`Edit ${org.name}`} closeOnClickOutside={false}>
                <EditOrgForm org={org} onCompleteAction={close} />
            </Modal>
            <InfoTooltip label="View Users" withArrow>
                <ActionIcon
                    size="sm"
                    variant="subtle"
                    color="blue"
                    onClick={() => router.push(Routes.adminTeam({ orgSlug: org.slug }))}
                    aria-label={`View users for ${org.name}`}
                >
                    <UsersIcon />
                </ActionIcon>
            </InfoTooltip>
            <InfoTooltip label="Org Settings" withArrow>
                <ActionIcon
                    size="sm"
                    variant="subtle"
                    color="blue"
                    onClick={() => router.push(Routes.adminSettings({ orgSlug: org.slug }))}
                    aria-label={`Settings for ${org.name}`}
                >
                    <GearIcon />
                </ActionIcon>
            </InfoTooltip>
            <InfoTooltip label="View Studies" withArrow>
                <ActionIcon
                    size="sm"
                    variant="subtle"
                    color="blue"
                    onClick={() => router.push(Routes.orgDashboard({ orgSlug: org.slug }))}
                    aria-label={`View studies for ${org.name}`}
                >
                    <UserListIcon />
                </ActionIcon>
            </InfoTooltip>
            <InfoTooltip label="Edit" withArrow>
                <ActionIcon size="sm" variant="subtle" color="green" onClick={open} aria-label={`Edit ${org.name}`}>
                    <PencilIcon />
                </ActionIcon>
            </InfoTooltip>
            <SuretyGuard onConfirmed={() => deleteOrg({ orgId: org.id })} label={`Delete ${org.name}`}>
                <TrashIcon />
            </SuretyGuard>
        </Group>
    )
}
