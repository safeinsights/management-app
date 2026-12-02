import type { StudyCodeIDE } from '@/hooks/use-ide-files'

const isFilesReviewState = (ide: StudyCodeIDE) => !ide.isLoadingFiles && !ide.showEmptyState

type LaunchIdeVisibility = {
    ide: StudyCodeIDE
    isEditable?: boolean
    showLaunchIde?: boolean
    isExploreMode?: boolean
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
    isExploreMode = false,
}: LaunchIdeVisibility) => isEditable && showLaunchIde && (isExploreMode || isFilesReviewState(ide))
