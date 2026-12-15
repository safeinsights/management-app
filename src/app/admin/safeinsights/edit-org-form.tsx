'use client'

import { useForm, zodResolver, type FC, useMutation } from '@/common'
import { Button, Switch, Textarea, TextInput, Select } from '@mantine/core'
import { updateOrgAction, insertOrgAction, fetchAdminOrgsWithStatsAction } from '@/server/actions/org.actions'
import { orgSchema, type ValidatedOrg } from '@/schema/org'
import { type ActionSuccessType } from '@/lib/types'
import { reportError } from '@/components/errors'
import { resizableTextareaProps } from '@/components/textarea-resize'
import { queryKeys } from '@/lib/query-keys'

type Org = ActionSuccessType<typeof fetchAdminOrgsWithStatsAction>[number]
type NewOrg = Omit<Org, 'id'>
type StoredSettings = { publicKey?: string; fusionEnabled?: boolean }

const getInitialValues = (orgData?: Org | NewOrg): ValidatedOrg => {
    if (!orgData) {
        return {
            slug: '',
            name: '',
            email: '',
            type: 'enclave',
            settings: { publicKey: '' },
            description: null,
        } as ValidatedOrg
    }

    const settings = orgData.settings as StoredSettings | null
    const fusionEnabled = settings?.fusionEnabled === true

    if (orgData.type === 'enclave') {
        return {
            ...orgData,
            type: 'enclave',
            settings: { publicKey: settings?.publicKey || '', fusionEnabled },
        } as ValidatedOrg
    } else {
        return {
            ...orgData,
            type: 'lab',
            settings: { fusionEnabled },
        } as ValidatedOrg
    }
}

// The fusion flag applies to both org types, so it survives a type change.
const settingsForType = (type: ValidatedOrg['type'], current: ValidatedOrg['settings']): ValidatedOrg['settings'] => {
    const fusionEnabled = current.fusionEnabled === true
    return type === 'enclave' ? { publicKey: '', fusionEnabled } : { fusionEnabled }
}

const useUpsertOrg = (org: Org | NewOrg | undefined, onCompleteAction?: () => void) => {
    return useMutation({
        mutationFn: async (data: ValidatedOrg) => {
            if (org && 'id' in org) return await updateOrgAction({ id: org.id, ...data })
            return await insertOrgAction(data)
        },
        invalidates: () => [queryKeys.orgs()],
        // Not awaited: refetching every org's counts would hold the dialog open (OTTER-877).
        awaitInvalidation: false,
        onError: (error: unknown) => {
            reportError(error)
        },
        onSettled: () => onCompleteAction?.(),
    })
}

export const EditOrgForm: FC<{
    org?: Org | NewOrg
    onCompleteAction?: () => void
}> = ({ org, onCompleteAction }) => {
    const form = useForm<ValidatedOrg>({
        validate: zodResolver(orgSchema),
        initialValues: getInitialValues(org),
        validateInputOnBlur: true,
    })
    const { isPending, mutate: upsertOrg } = useUpsertOrg(org, onCompleteAction)

    const isEnclave = form.values.type === 'enclave'

    return (
        <form onSubmit={form.onSubmit((values) => upsertOrg(values))}>
            <TextInput
                label="Slug"
                placeholder="Enter slug"
                data-autofocus
                name="slug"
                key={form.key('slug')}
                disabled={org && 'id' in org && !!org.id}
                {...form.getInputProps('slug')}
                required
            />

            <TextInput
                label="Name"
                placeholder="Enter your name"
                name="name"
                key={form.key('name')}
                {...form.getInputProps('name')}
                required
            />

            <TextInput
                label="Email"
                placeholder="Enter your email"
                description="Used for study notifications"
                name="email"
                key={form.key('email')}
                {...form.getInputProps('email')}
                required
            />

            <Select
                label="Organization Type"
                description="Type determines the role of users in this organization"
                name="type"
                key={form.key('type')}
                data={[
                    { value: 'enclave', label: 'Enclave (Data Partner)' },
                    { value: 'lab', label: 'Lab (Research Organization)' },
                ]}
                {...form.getInputProps('type')}
                onChange={(value) => {
                    const type = value as ValidatedOrg['type']
                    form.setFieldValue('type', type)
                    form.setFieldValue('settings', settingsForType(type, form.values.settings))
                }}
                required
            />

            {isEnclave && (
                <Textarea
                    label="Public Key"
                    {...resizableTextareaProps()}
                    description="Validates server authentication JWT"
                    placeholder="Enter your public key"
                    name="settings.publicKey"
                    key={form.key('settings.publicKey')}
                    {...form.getInputProps('settings.publicKey')}
                    required
                />
            )}

            <Switch
                mt="md"
                label="Fusion enabled"
                description="Lets this organization take part in fusion studies"
                name="settings.fusionEnabled"
                key={form.key('settings.fusionEnabled')}
                {...form.getInputProps('settings.fusionEnabled', { type: 'checkbox' })}
            />

            <Button type="submit" fullWidth mt="md" loading={isPending}>
                Submit
            </Button>
        </form>
    )
}
