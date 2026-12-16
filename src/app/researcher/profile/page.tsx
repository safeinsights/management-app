'use client'

import { ProfessionalProfile, ProfessionalProfileLayout } from '@/components/professional-profile/professional-profile'
import { useProfessionalProfile } from '@/components/professional-profile/use-professional-profile'

export default function ResearcherProfilePage() {
    const { data } = useProfessionalProfile()

    return (
        <ProfessionalProfileLayout>
            <ProfessionalProfile data={data} />
        </ProfessionalProfileLayout>
    )
}
