'use client'

import { Stack } from '@mantine/core'
import { PROFILE_LIMITS, type AffiliationValues } from '@/schema/researcher-profile'
import type { ProfessionalProfileData } from './use-professional-profile'
import { ProfileTextField } from './profile-field'
import { LinkCell, ProfileListSection, type ProfileListColumn } from './profile-list-section'
import type { ProfileForm } from './use-profile-form'

const AFFILIATION_COLUMNS: ProfileListColumn<AffiliationValues>[] = [
    { header: 'Institution / Organization', cell: ({ affiliation }) => affiliation },
    { header: 'Position / Role', cell: ({ position }) => position },
    { header: 'Institutional profile page', cell: ({ profileUrl }) => <LinkCell url={profileUrl} /> },
]

function AffiliationFields({ profile, index }: { profile: ProfileForm; index: number }) {
    return (
        <Stack gap="xxs">
            <ProfileTextField
                form={profile.form}
                path={`affiliations.${index}.affiliation`}
                label="Institution / Organization"
                required
                max={PROFILE_LIMITS.affiliation}
                readOnly={profile.isSaving}
            />
            <ProfileTextField
                form={profile.form}
                path={`affiliations.${index}.position`}
                label="Position / Role"
                required
                max={PROFILE_LIMITS.position}
                readOnly={profile.isSaving}
            />
            <ProfileTextField
                form={profile.form}
                path={`affiliations.${index}.profileUrl`}
                label="Institutional profile page"
                placeholder="https://www.example.com"
                readOnly={profile.isSaving}
            />
        </Stack>
    )
}

const savedAffiliations = ({ affiliations }: ProfessionalProfileData) =>
    affiliations.map(({ affiliation, position, profileUrl }) => ({
        affiliation,
        position,
        profileUrl: profileUrl ?? '',
    }))

export function AffiliationSection({ profile, data }: { profile: ProfileForm; data: ProfessionalProfileData }) {
    return (
        <ProfileListSection
            title="Current affiliation"
            columns={AFFILIATION_COLUMNS}
            itemLabel="current affiliation"
            addLabel="Add another current affiliation"
            list={profile.affiliations}
            savedEntries={savedAffiliations(data)}
            isEditing={profile.isEditing}
            isSaving={profile.isSaving}
            renderFields={(index) => <AffiliationFields profile={profile} index={index} />}
        />
    )
}
