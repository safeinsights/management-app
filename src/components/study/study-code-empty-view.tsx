import { useRef, type FC } from 'react'
import { Anchor, Box, Divider, Paper, Stack, Text, ThemeIcon } from '@mantine/core'
import { FileArrowUpIcon } from '@phosphor-icons/react/dist/ssr'
import type { FileWithPath } from '@mantine/dropzone'
import { ACCEPTED_FILE_FORMATS_TEXT, MAX_UPLOAD_FILE_HINT } from '@/lib/types'
import { FileDropOverlay } from './file-drop-overlay'
import { LaunchIdeControl } from './launch-ide-control'
import { UploadFilesButton } from './upload-files-button'
import { fontWeight, semanticColor } from '@/theme/tokens'

interface StarterFile {
    name: string
    url: string
}

interface StudyCodeEmptyViewProps {
    launchWorkspace: (options?: { sameWindow?: boolean }) => void
    uploadFiles: (files: FileWithPath[]) => void
    isUploading: boolean
    starterFiles: StarterFile[]
    showLaunchIde?: boolean
    /** False once the round has been submitted: nothing here may add code any more (OTTER-693). */
    isEditable?: boolean
}

type WriteCodeInIdePanelProps = Pick<StudyCodeEmptyViewProps, 'launchWorkspace'> & { isVisible: boolean }

const WriteCodeInIdePanel: FC<WriteCodeInIdePanelProps> = ({ isVisible, launchWorkspace }) => {
    if (!isVisible) return null

    return (
        <>
            <Paper bg={semanticColor('highlight.bg.light')} p="lg" radius="md">
                <Stack gap="sm">
                    <Text fw={fontWeight.bold}>Write and test your code in IDE (recommended)</Text>
                    <Text size="sm" c="dimmed">
                        IDE is pre-configured to help you write your code and test it against example data. It will open
                        in a new tab and you can write your code there. All files created in the IDE will populate here.
                    </Text>
                    <Box>
                        <LaunchIdeControl onLaunch={launchWorkspace} align="flex-start" />
                    </Box>
                    <Text size="sm">
                        <Text span fw={fontWeight.bold}>
                            Note:{' '}
                        </Text>
                        After creating or editing files in the IDE, please return here to submit your code to the Data
                        Partner.
                    </Text>
                </Stack>
            </Paper>
            <Divider label="OR" labelPosition="center" my="sm" />
        </>
    )
}

export function StudyCodeEmptyView({
    launchWorkspace,
    uploadFiles,
    isUploading,
    starterFiles,
    showLaunchIde = true,
    isEditable = true,
}: StudyCodeEmptyViewProps) {
    const openRef = useRef<() => void>(null)
    const starterLink = starterFiles[0]
    const showIdeOption = isEditable && showLaunchIde
    const isUploadDisabled = !isEditable || isUploading

    return (
        <Stack gap="md">
            <Text size="sm">
                To prepare your code, upload existing files
                {showIdeOption ? ' or write new code in our Integrated Development Environment (IDE)' : ''}. Once ready,
                submit your files to the Data Partner to run against their dataset.
            </Text>

            <WriteCodeInIdePanel isVisible={showIdeOption} launchWorkspace={launchWorkspace} />

            <FileDropOverlay onDrop={uploadFiles} disabled={isUploadDisabled} showHelperText={false} openRef={openRef}>
                <Paper withBorder p="lg" radius="md">
                    <Stack gap="sm">
                        <Text fw={fontWeight.bold}>Upload your files</Text>
                        <Text size="sm" c="dimmed">
                            Make sure that your main file contains the <StarterCodeLink file={starterLink} /> provided
                            by the Data Partner for accessing their datasets. You may also continue to edit your
                            uploaded files in the IDE before submitting them to the Data Partner.
                        </Text>
                        <Box mt="sm">
                            <Stack gap="xs" align="flex-start">
                                <ThemeIcon variant="light" color="grey" size="xl" radius="md">
                                    <FileArrowUpIcon size={24} />
                                </ThemeIcon>
                                <Text fw={fontWeight.semibold}>Drop your files</Text>
                                <Text size="xs" c="dimmed">
                                    {ACCEPTED_FILE_FORMATS_TEXT}
                                </Text>
                                <Text size="xs" c="dimmed">
                                    {MAX_UPLOAD_FILE_HINT}
                                </Text>
                                <UploadFilesButton openRef={openRef} disabled={isUploadDisabled} />
                            </Stack>
                        </Box>
                    </Stack>
                </Paper>
            </FileDropOverlay>
        </Stack>
    )
}

function StarterCodeLink({ file }: { file: StarterFile | undefined }) {
    if (!file) return <>starter code</>
    return (
        <Anchor href={file.url} target="_blank">
            Starter code
        </Anchor>
    )
}
