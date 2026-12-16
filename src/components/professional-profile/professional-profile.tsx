'use client'

import type { ReactNode } from 'react'
import dayjs from 'dayjs'
import { Button, Container, Divider, Group, Loader, Paper, Select, Stack, Text, Title } from '@mantine/core'
import { FormFieldLabel } from '@/components/form-field-label'
import { PageHeader } from '@/components/page-header'
import { AffiliationSection } from './affiliation-section'
import { ResearchWorkSection } from './research-work-section'
import type { ProfessionalProfileData } from './use-professional-profile'
import { useProfileForm, type ProfileForm } from './use-profile-form'
import { profileFieldId } from './use-profile-list'

export function ProfessionalProfileLayout({ children }: { children: ReactNode }) {
    return (
        <Container size="lg" py="xl">
            <Stack gap="xl">
                <PageHeader title="Researcher profile" />
                <Text c="dimmed">
                    Your professional research profile helps Data Partners assess your research background, experience,
                    and credibility while reviewing the study proposal. A complete and up-to-date profile can avoid
                    additional questions and delays in the review process.
                </Text>
                {children}
            </Stack>
        </Container>
    )
}

function ProfileEmail({
    profile,
    emails,
}: {
    profile: Pick<ProfileForm, 'form' | 'isEditing' | 'isSaving' | 'hasEmailChoice' | 'displayEmail'>
    emails: string[]
}) {
    if (!profile.isEditing || !profile.hasEmailChoice) return <Text>{profile.displayEmail}</Text>

    return (
        <div>
            <FormFieldLabel label="Email address" required inputId={profileFieldId('email')} />
            <Select
                id={profileFieldId('email')}
                description="Select a primary email address to be shown to Data Partners"
                data={emails}
                allowDeselect={false}
                readOnly={profile.isSaving}
                maw={400}
                {...profile.form.getInputProps('email')}
            />
        </div>
    )
}

function LastUpdated({ savedAt }: { savedAt: Date | string | null }) {
    if (!savedAt) return null
    return (
        <Text size="sm" c="dimmed">
            Last updated {dayjs(savedAt).format('MMMM DD, YYYY')}
        </Text>
    )
}

function ProfileHeader({ profile, emails }: { profile: ProfileForm; emails: string[] }) {
    const editButton = !profile.isEditing && (
        <Button variant="outline" onClick={profile.edit}>
            Edit profile
        </Button>
    )

    return (
        <Group justify="space-between" align="flex-start" wrap="nowrap">
            <Stack gap="xs">
                <Title order={2}>{profile.fullName}</Title>
                <ProfileEmail profile={profile} emails={emails} />
            </Stack>
            <Stack gap="xs" align="flex-end">
                {editButton}
                <LastUpdated savedAt={profile.savedAt} />
            </Stack>
        </Group>
    )
}

function ProfileFooter({ profile }: { profile: Pick<ProfileForm, 'isEditing' | 'isSaving' | 'hasSaved' | 'cancel'> }) {
    if (!profile.isEditing) return null

    const cancelButton = profile.hasSaved && (
        <Button variant="outline" onClick={profile.cancel} disabled={profile.isSaving}>
            Cancel
        </Button>
    )
    const saveLabel = profile.hasSaved ? 'Save changes' : 'Save'

    return (
        <Group justify="flex-end">
            {cancelButton}
            <Button
                type="submit"
                disabled={profile.isSaving}
                leftSection={profile.isSaving ? <Loader size="xs" /> : undefined}
            >
                {profile.isSaving ? 'Saving…' : saveLabel}
            </Button>
        </Group>
    )
}

function ProfileCard({ data }: { data: ProfessionalProfileData }) {
    const profile = useProfileForm(data)

    return (
        <Paper p="xl" radius="sm">
            <form onSubmit={profile.submit} noValidate>
                <Stack gap="lg">
                    <ProfileHeader profile={profile} emails={data.verifiedEmails} />
                    <Divider />
                    <AffiliationSection profile={profile} data={data} />
                    <ResearchWorkSection profile={profile} data={data} />
                    <ProfileFooter profile={profile} />
                </Stack>
            </form>
        </Paper>
    )
}

export function ProfessionalProfile({ data }: { data: ProfessionalProfileData | null }) {
    if (!data) return null
    return <ProfileCard data={data} />
}
