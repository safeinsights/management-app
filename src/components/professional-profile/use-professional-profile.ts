'use client'

import { useQuery } from '@/common'
import { queryKeys } from '@/lib/query-keys'
import { getProfessionalProfileAction } from '@/server/actions/researcher-profile.actions'

export function useProfessionalProfile() {
    const query = useQuery({
        queryKey: queryKeys.professionalProfile(),
        queryFn: () => getProfessionalProfileAction(),
    })

    return { data: query.data ?? null }
}

export type ProfessionalProfileData = NonNullable<ReturnType<typeof useProfessionalProfile>['data']>
