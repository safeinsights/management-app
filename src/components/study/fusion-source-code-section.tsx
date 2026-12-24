'use client'

import type { FC, ReactNode } from 'react'
import {
    ActionIcon,
    Button,
    FileButton,
    Group,
    Paper,
    Radio,
    Skeleton,
    Stack,
    Table,
    Tabs,
    Text,
    Title,
} from '@mantine/core'
import { TrashIcon } from '@phosphor-icons/react/dist/ssr'
import type { FusionSourceCode } from '@/hooks/use-fusion-source-code'
import { ACCEPTED_FILE_FORMATS_TEXT, MAX_UPLOAD_FILE_HINT } from '@/lib/types'
import { semanticColor } from '@/theme/tokens'

type Source = FusionSourceCode['sources'][number]

type SourcePanelProps = { source: Source; fusion: FusionSourceCode; isEditable: boolean }

const NoFilesRow: FC<{ isVisible: boolean; folder: string }> = ({ isVisible, folder }) => {
    if (!isVisible) return null

    return (
        <Table.Tr>
            <Table.Td colSpan={3}>
                <Text size="sm" c={semanticColor('text.secondary')}>
                    No files yet. Upload them here, or create them in the IDE under {folder}.
                </Text>
            </Table.Td>
        </Table.Tr>
    )
}

const UploadControl: FC<SourcePanelProps> = ({ source, fusion, isEditable }) => {
    if (!isEditable) return null

    return (
        <Group gap="sm">
            <FileButton multiple onChange={(files) => fusion.uploadFiles(source.slug, files)}>
                {(props) => (
                    <Button variant="outline" loading={fusion.isUploading} {...props}>
                        Upload files
                    </Button>
                )}
            </FileButton>
            <Text size="sm" c={semanticColor('text.secondary')}>
                {ACCEPTED_FILE_FORMATS_TEXT} {MAX_UPLOAD_FILE_HINT}
            </Text>
        </Group>
    )
}

const SourcePanel: FC<SourcePanelProps> = ({ source, fusion, isEditable }) => (
    <Stack gap="md" data-testid={`fusion-source-code-${source.slug}`}>
        <Table>
            <Table.Thead>
                <Table.Tr>
                    <Table.Th>Main file</Table.Th>
                    <Table.Th w="100%">File</Table.Th>
                    <Table.Th />
                </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
                <NoFilesRow isVisible={source.files.length === 0} folder={`fusion/${source.slug}`} />
                {source.files.map((file) => (
                    <Table.Tr key={file.name}>
                        <Table.Td>
                            <Radio
                                aria-label={`Use ${file.name} as the main file for ${source.name}`}
                                checked={source.mainFile === file.name}
                                disabled={!isEditable}
                                onChange={() => fusion.selectMainFile(source.slug, file.name)}
                            />
                        </Table.Td>
                        <Table.Td>{file.name}</Table.Td>
                        <Table.Td>
                            <ActionIcon
                                variant="subtle"
                                aria-label={`Delete ${file.name} for ${source.name}`}
                                disabled={!isEditable || fusion.isDeleting}
                                onClick={() => fusion.removeFile(source.slug, file.name)}
                            >
                                <TrashIcon aria-hidden />
                            </ActionIcon>
                        </Table.Td>
                    </Table.Tr>
                ))}
            </Table.Tbody>
        </Table>
        <UploadControl source={source} fusion={fusion} isEditable={isEditable} />
    </Stack>
)

const SourceTabs: FC<{ fusion: FusionSourceCode; isEditable: boolean }> = ({ fusion, isEditable }) => {
    if (fusion.isLoading) return <Skeleton height={160} radius="md" />

    return (
        // Keyed on the first source so the tab is chosen once the list arrives.
        <Tabs key={fusion.sources[0]?.slug} defaultValue={fusion.sources[0]?.slug} keepMounted={false}>
            <Tabs.List mb="md">
                {fusion.sources.map((source) => (
                    <Tabs.Tab key={source.slug} value={source.slug}>
                        {source.name}
                    </Tabs.Tab>
                ))}
            </Tabs.List>
            {fusion.sources.map((source) => (
                <Tabs.Panel key={source.slug} value={source.slug}>
                    <SourcePanel source={source} fusion={fusion} isEditable={isEditable} />
                </Tabs.Panel>
            ))}
        </Tabs>
    )
}

type FusionSourceCodeSectionProps = {
    fusion: FusionSourceCode
    description: string
    isEditable: boolean
    /** Why a submit was blocked, on a page where no files card above can say so. */
    error?: ReactNode
}

/** A fusion study runs code at every Data Partner; this holds the code for all but the first. */
export const FusionSourceCodeSection: FC<FusionSourceCodeSectionProps> = ({
    fusion,
    description,
    isEditable,
    error,
}) => {
    if (!fusion.isFusion) return null

    return (
        <Paper p="xxl" data-testid="fusion-source-code-section">
            <Stack gap="lg">
                <Stack gap="xxs">
                    <Title order={3} fz="lg" c={semanticColor('text.primary')}>
                        Code for additional Data Partners
                    </Title>
                    <Text size="sm" c={semanticColor('text.primary')}>
                        {description}
                    </Text>
                </Stack>
                <SourceTabs fusion={fusion} isEditable={isEditable} />
                {error}
            </Stack>
        </Paper>
    )
}
