'use client'

import { useSpyMode } from './spy-mode-context'

// https://www.youtube.com/watch?v=pXPXMxsXT28
export function PiSymbol() {
    const { isSpyMode, toggleSpyMode } = useSpyMode()

    return (
        // A hidden easter egg that toggles spy mode, pointer only on purpose.
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
        <div className={`pi-symbol ${isSpyMode ? 'visible' : ''}`} onClick={toggleSpyMode}>
            𝜋
        </div>
    )
}
