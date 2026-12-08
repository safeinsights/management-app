import type { StudyCodeIDE } from '@/hooks/use-ide-files'

const isFilesReviewState = (ide: StudyCodeIDE) => !ide.isLoadingFiles && !ide.showEmptyState

/**
 * `card`: the standalone Code files card. `nested`: inside a caller's panel, which owns the card and
 * Launch IDE. `explore`: Explore example data before approval, with no upload and no main file to pick.
 */
export type YourFilesLayout = 'card' | 'nested' | 'explore'

type LaunchIdeVisibility = {
    ide: StudyCodeIDE
    isEditable?: boolean
    showLaunchIde?: boolean
    layout?: YourFilesLayout
}

/**
 * Whether the header Launch IDE shows. Shared because the Code files card renders it for Submit code
 * while /resubmit renders it from the step header, and the two must not drift. Explore example data
 * has no empty view to launch from, so its header keeps the button with or without files.
 */
export const showsLaunchIdeControl = ({
    ide,
    isEditable = true,
    showLaunchIde = true,
    layout = 'card',
}: LaunchIdeVisibility) => isEditable && showLaunchIde && (layout === 'explore' || isFilesReviewState(ide))
