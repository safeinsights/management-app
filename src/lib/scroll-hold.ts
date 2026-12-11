import { MAIN_CONTENT_ID } from '@/lib/constants'

// Decrypting mounts the outputs table and the Decision card above an open history row, so the row
// the reader is on would jump off screen (Figma note "hold the row's scroll position", OTTER-1099).
// There is one window scroll, so there is at most one hold.
let releaseActive: (() => void) | null = null

const RELEASE_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const

export function holdScrollPosition(element: HTMLElement | undefined): void {
    releaseScrollPosition()
    if (!element) return

    const startTop = element.getBoundingClientRect().top
    let expectedY = window.scrollY
    // Where the element sits in the page. Only layout moves it there; scrolling does not.
    let pageTop = startTop + expectedY

    const correct = () => {
        if (!element.isConnected) {
            releaseScrollPosition()
            return
        }
        const top = element.getBoundingClientRect().top
        pageTop = top + window.scrollY
        if (Math.abs(top - startTop) >= 1) window.scrollBy({ top: top - startTop, behavior: 'instant' })
        // A scroll the browser made in this layout (scroll anchoring, clamping) is not the reader's.
        expectedY = window.scrollY
    }

    // ResizeObserver runs after layout and before paint, so the shift is never painted.
    const observer = new ResizeObserver(correct)
    observer.observe(document.body)
    const main = document.getElementById(MAIN_CONTENT_ID)
    if (main) observer.observe(main)

    // Any input ends the hold, so the page never scrolls under a reviewer who is typing.
    const release = () => releaseScrollPosition()
    // A browser scroll from a layout the observer has not seen yet arrives first, and the element
    // has moved in the page; a reader's scroll leaves it where it was.
    const movedInPage = () => Math.abs(element.getBoundingClientRect().top + window.scrollY - pageTop) >= 1
    const onScroll = () => {
        if (!element.isConnected || movedInPage()) correct()
        else if (Math.abs(window.scrollY - expectedY) > 1) releaseScrollPosition()
    }
    const listenerOptions = { capture: true, passive: true }
    for (const type of RELEASE_EVENTS) window.addEventListener(type, release, listenerOptions)
    window.addEventListener('scroll', onScroll, listenerOptions)

    releaseActive = () => {
        observer.disconnect()
        for (const type of RELEASE_EVENTS) window.removeEventListener(type, release, listenerOptions)
        window.removeEventListener('scroll', onScroll, listenerOptions)
    }
}

export function releaseScrollPosition(): void {
    const release = releaseActive
    releaseActive = null
    release?.()
}

export function isScrollPositionHeld(): boolean {
    return releaseActive !== null
}
