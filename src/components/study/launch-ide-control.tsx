'use client'

import type { FC, ReactNode } from 'react'
import { Button, Group, HoverCard, Stack, Text } from '@mantine/core'
import { ArrowSquareOutIcon, WarningIcon } from '@phosphor-icons/react/dist/ssr'
import type { StudyCodeIDE } from '@/hooks/use-ide-files'
import { fontWeight, semanticColor } from '@/theme/tokens'

const LABEL = 'Launch IDE'

const UNCLAIMED_HELPER = 'Launching locks the IDE to you for this study.'

const ENABLED_HOVER_CARD =
    "Opens your files in the IDE where you can edit and refine your code. When you're done, return here to submit."

const UNAVAILABLE_TITLE = 'IDE unavailable'
const unavailableBody = (ideOwnerName: string | null) =>
    `${ideOwnerName ?? 'Another researcher'} is using the IDE for this study. Only the first researcher to launch it can use it, so the IDE will not be available to you for this study.`

/**
 * Shown under the button only while the IDE is unclaimed, which is the one moment the warning is
 * actionable — once anyone has launched, the lock is already spent.
 */
const UnclaimedHelperText: FC<{ isVisible: boolean }> = ({ isVisible }) => {
    if (!isVisible) return null

    return (
        <Group gap="xxs" wrap="nowrap">
            <WarningIcon size={12} weight="fill" color={semanticColor('warning.bg.dark')} aria-hidden />
            <Text size="xs" c={semanticColor('text.secondary')}>
                {UNCLAIMED_HELPER}
            </Text>
        </Group>
    )
}

type LaunchIdeControlProps = {
    /** False in view-only mode, where the card hides the control outright. */
    isVisible?: boolean
    /** True once any researcher has launched; drives solid vs outline. */
    isClaimed: boolean
    /** False only when someone else holds it. */
    canLaunch: boolean
    ideOwnerName: string | null
    isLaunching: boolean
    onLaunch: () => void
    /** Right in a card header, left in the empty state's panel — the caller owns its own layout. */
    align?: 'flex-start' | 'flex-end'
    /** False on Edit code, whose design omits the lock warning (OTTER-778). */
    showLockHelper?: boolean
    /** Explore example data puts the lock warning on the button's row, to its left. */
    helperPlacement?: HelperPlacement
}

type HelperPlacement = 'below' | 'beside'

/**
 * The one Launch IDE control. One label with the variant carrying the meaning, per OTTER-693.
 * Failures and progress are not shown here: they belong to IdeLaunchFailedModal and
 * IdeLaunchProgressModal, which the card mounting this control also mounts.
 */
export const LaunchIdeControl: FC<LaunchIdeControlProps> = ({
    isVisible = true,
    isClaimed,
    canLaunch,
    ideOwnerName,
    isLaunching,
    onLaunch,
    align = 'flex-end',
    showLockHelper = true,
    helperPlacement = 'below',
}) => {
    if (!isVisible) return null

    const button = (
        <Button
            variant={isClaimed ? 'outline' : 'filled'}
            disabled={!canLaunch}
            loading={isLaunching}
            rightSection={<ArrowSquareOutIcon size={16} weight="bold" />}
            onClick={onLaunch}
        >
            {LABEL}
        </Button>
    )

    const control = (
        <HoverCard width={300} withArrow shadow="md" position="bottom-end">
            {/* A disabled Mantine Button fires no pointer events, so the target has to be a
                wrapper rather than the button, or the unavailable card never shows. */}
            <HoverCard.Target>
                <div>{button}</div>
            </HoverCard.Target>
            <HoverCard.Dropdown>
                <LaunchHoverCardBody canLaunch={canLaunch} ideOwnerName={ideOwnerName} />
            </HoverCard.Dropdown>
        </HoverCard>
    )
    const helper = <UnclaimedHelperText isVisible={showLockHelper && !isClaimed} />

    return (
        <ControlLayout placement={helperPlacement} align={align} helper={helper}>
            {control}
        </ControlLayout>
    )
}

const ControlLayout: FC<{
    placement: HelperPlacement
    align: 'flex-start' | 'flex-end'
    helper: ReactNode
    children: ReactNode
}> = ({ placement, align, helper, children }) => {
    if (placement === 'beside') {
        return (
            <Group gap="xs" wrap="nowrap">
                {helper}
                {children}
            </Group>
        )
    }

    return (
        <Stack gap="xxs" align={align}>
            {children}
            {helper}
        </Stack>
    )
}

/** The header Launch IDE, mapped from the hook in one place so its two callers cannot drift. */
export const IdeLaunchAction: FC<{
    ide: StudyCodeIDE
    isVisible: boolean
    showLockHelper?: boolean
    helperPlacement?: HelperPlacement
}> = ({ ide, isVisible, showLockHelper, helperPlacement }) => (
    <LaunchIdeControl
        isVisible={isVisible}
        showLockHelper={showLockHelper}
        helperPlacement={helperPlacement}
        isClaimed={ide.isIdeClaimed}
        canLaunch={ide.canEditInIde}
        ideOwnerName={ide.ideOwnerName}
        isLaunching={ide.isLaunching}
        onLaunch={ide.launchWorkspace}
    />
)

const LaunchHoverCardBody: FC<{ canLaunch: boolean; ideOwnerName: string | null }> = ({ canLaunch, ideOwnerName }) => {
    if (canLaunch) return <Text size="sm">{ENABLED_HOVER_CARD}</Text>

    return (
        <Stack gap="xxs">
            <Text size="sm" fw={fontWeight.semibold}>
                {UNAVAILABLE_TITLE}
            </Text>
            <Text size="sm">{unavailableBody(ideOwnerName)}</Text>
        </Stack>
    )
}
