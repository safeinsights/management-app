'use client'

import type { FC } from 'react'
import { Button, HoverCard, Stack, Text } from '@mantine/core'
import { ArrowSquareOutIcon } from '@phosphor-icons/react/dist/ssr'
import type { StudyCodeIDE } from '@/hooks/use-ide-files'

const LABEL = 'Launch IDE'

const HOVER_CARD =
    "Opens your files in the IDE where you can edit and refine your code. When you're done, return here to submit."

type LaunchIdeControlProps = {
    /** False in view-only mode, where the card hides the control outright. */
    isVisible?: boolean
    onLaunch: () => void
    /** Right in a card header, left in the empty state's panel — the caller owns its own layout. */
    align?: 'flex-start' | 'flex-end'
}

/**
 * The one Launch IDE control. It opens the IDE in a new tab, which shows the launch's progress and
 * failures itself; every researcher on the study shares that one IDE.
 */
export const LaunchIdeControl: FC<LaunchIdeControlProps> = ({ isVisible = true, onLaunch, align = 'flex-end' }) => {
    if (!isVisible) return null

    return (
        <Stack gap="xxs" align={align}>
            <HoverCard width={300} withArrow shadow="md" position="bottom-end">
                <HoverCard.Target>
                    <Button rightSection={<ArrowSquareOutIcon size={16} weight="bold" />} onClick={onLaunch}>
                        {LABEL}
                    </Button>
                </HoverCard.Target>
                <HoverCard.Dropdown>
                    <Text size="sm">{HOVER_CARD}</Text>
                </HoverCard.Dropdown>
            </HoverCard>
        </Stack>
    )
}

/** The header Launch IDE, mapped from the hook in one place so its two callers cannot drift. */
export const IdeLaunchAction: FC<{ ide: StudyCodeIDE; isVisible: boolean }> = ({ ide, isVisible }) => (
    <LaunchIdeControl isVisible={isVisible} onLaunch={ide.launchWorkspace} />
)
