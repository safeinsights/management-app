'use client'

import { useParams } from 'next/navigation'
import { useQuery } from '@/common'
import { isActionError } from '@/lib/errors'
import { fetchOrgDataSourcesAction } from '@/server/actions/data-sources.actions'
import { queryKeys } from '@/lib/query-keys'

export function useOrgDataSources(orgSlugOverride?: string) {
    const params = useParams<{ orgSlug: string }>()
    const orgSlug = orgSlugOverride || params.orgSlug

    const query = useQuery({
        queryKey: queryKeys.orgDataSources(orgSlug),
        queryFn: () => fetchOrgDataSourcesAction({ orgSlug }),
        enabled: !!orgSlug,
    })

    const dataSources = query.data && !isActionError(query.data) ? query.data : []
    const options = dataSources.map((ds) => ({ value: ds.id, label: ds.name }))

    // Only a failed first load: a failed background refetch still has the earlier options to show.
    const loadError = query.isLoadingError ? query.error : null

    return { options, isLoading: query.isLoading, loadError }
}
