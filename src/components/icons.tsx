'use client'

import { InfoIcon as SVGIcon, CaretRightIcon } from '@phosphor-icons/react/dist/ssr'
import { ActionIcon, ActionIconProps } from '@mantine/core'
import { forwardRef } from 'react'
import { semanticColor } from '@/theme/tokens'

type InfoIconProps = Omit<ActionIconProps, 'size' | 'color'> & {
    size?: number
    color?: string
    'aria-label'?: string
}

export const InfoIcon = forwardRef<HTMLButtonElement, InfoIconProps>(({ size, color, ...iconProps }, ref) => (
    <ActionIcon variant="transparent" aria-label="More information" {...iconProps} ref={ref}>
        <SVGIcon color={color ?? semanticColor('text.secondary')} weight="fill" size={size} />
    </ActionIcon>
))
InfoIcon.displayName = 'InfoIcon'

export function ToggleChevron({ isExpanded, openTo = 'up' }: { isExpanded: boolean; openTo?: 'up' | 'down' }) {
    return (
        <CaretRightIcon size={12} weight="bold" className="rotatable" data-rotated={isExpanded ? openTo : undefined} />
    )
}
