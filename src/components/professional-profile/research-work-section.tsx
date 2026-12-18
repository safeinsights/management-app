'use client'

import { Stack } from '@mantine/core'
import { PROFILE_LIMITS, type ResearchWorkValues } from '@/schema/researcher-profile'
import type { ProfessionalProfileData } from './use-professional-profile'
import { ProfileTextField } from './profile-field'
import { LinkCell, ProfileListSection, type ProfileListColumn } from './profile-list-section'
import type { ProfileForm } from './use-profile-form'

const RESEARCH_WORK_COLUMNS: ProfileListColumn<ResearchWorkValues>[] = [
    { header: 'Description', cell: ({ description }) => description },
    { header: 'Link', cell: ({ url }) => <LinkCell url={url} /> },
]

function ResearchWorkFields({ profile, index }: { profile: ProfileForm; index: number }) {
    return (
        <Stack gap="xxs">
            <ProfileTextField
                form={profile.form}
                path={`researchWork.${index}.description`}
                label="Description"
                max={PROFILE_LIMITS.researchWorkDescription}
                placeholder="Briefly describe what this link is, such as the paper or presentation title."
                readOnly={profile.isSaving}
            />
            <ProfileTextField
                form={profile.form}
                path={`researchWork.${index}.url`}
                label="Link"
                placeholder="https://example.com/research-work"
                readOnly={profile.isSaving}
            />
        </Stack>
    )
}

const savedResearchWork = ({ researchWork }: ProfessionalProfileData) =>
    researchWork.map(({ description, url }) => ({ description, url }))

export function ResearchWorkSection({ profile, data }: { profile: ProfileForm; data: ProfessionalProfileData }) {
    return (
        <ProfileListSection
            title="Research work"
            description="Include up to five examples of your work such as a paper, conference poster, conference presentation, pre-registration, or research report."
            columns={RESEARCH_WORK_COLUMNS}
            itemLabel="research work"
            addLabel="Add another link"
            list={profile.researchWork}
            savedEntries={savedResearchWork(data)}
            isEditing={profile.isEditing}
            isSaving={profile.isSaving}
            renderFields={(index) => <ResearchWorkFields profile={profile} index={index} />}
        />
    )
}
