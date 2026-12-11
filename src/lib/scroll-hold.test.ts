import { beforeEach, describe, expect, it, vi } from '@/tests/unit.helpers'
import { holdScrollPosition, isScrollPositionHeld } from './scroll-hold'

// happy-dom's ResizeObserver never calls back, so the tests fire the hold's callback themselves.
const observers: FakeResizeObserver[] = []
class FakeResizeObserver {
    callback: ResizeObserverCallback
    connected = true
    constructor(callback: ResizeObserverCallback) {
        this.callback = callback
        observers.push(this)
    }
    observe() {}
    unobserve() {}
    disconnect() {
        this.connected = false
    }
}

const fireResize = () => {
    const observer = observers.at(-1)!
    if (observer.connected) observer.callback([], observer as unknown as ResizeObserver)
}

const setScrollY = (value: number) => Object.defineProperty(window, 'scrollY', { value, configurable: true })

function heldRow(startTop: number) {
    const row = document.createElement('div')
    document.body.appendChild(row)
    let top = startTop
    vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => ({ top, bottom: top + 100 }) as DOMRect)
    holdScrollPosition(row)
    return { row, moveTo: (next: number) => (top = next) }
}

describe('holdScrollPosition', () => {
    let scrollBy: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
        vi.stubGlobal('ResizeObserver', FakeResizeObserver)
        scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
        setScrollY(0)
    })

    it('scrolls by the drift when content above the element grows', () => {
        const { moveTo } = heldRow(531)
        moveTo(1361)
        fireResize()
        expect(scrollBy).toHaveBeenCalledTimes(1)
        expect(scrollBy).toHaveBeenCalledWith({ top: 830, behavior: 'instant' })
    })

    it('scrolls back up when content above the element shrinks', () => {
        const { moveTo } = heldRow(885)
        moveTo(751)
        fireResize()
        expect(scrollBy).toHaveBeenCalledWith({ top: -134, behavior: 'instant' })
    })

    it('ignores a drift under one pixel', () => {
        const { moveTo } = heldRow(300)
        moveTo(300.5)
        fireResize()
        expect(scrollBy).not.toHaveBeenCalled()
    })

    it('keeps holding after a scroll the browser made during layout', () => {
        const { moveTo } = heldRow(300)
        setScrollY(500)
        fireResize()
        window.dispatchEvent(new Event('scroll'))
        expect(isScrollPositionHeld()).toBe(true)

        moveTo(340)
        fireResize()
        expect(scrollBy).toHaveBeenCalledWith({ top: 40, behavior: 'instant' })
    })

    it.each(['pointerdown', 'keydown', 'wheel', 'touchstart'])('releases on %s', (type) => {
        const { moveTo } = heldRow(300)
        window.dispatchEvent(new Event(type))
        expect(isScrollPositionHeld()).toBe(false)

        moveTo(900)
        fireResize()
        expect(scrollBy).not.toHaveBeenCalled()
    })

    it('releases on a scroll the hold did not cause', () => {
        heldRow(300)
        setScrollY(250)
        window.dispatchEvent(new Event('scroll'))
        expect(isScrollPositionHeld()).toBe(false)
    })

    it('releases once the element leaves the document', () => {
        const { row, moveTo } = heldRow(300)
        row.remove()
        moveTo(900)
        fireResize()
        expect(scrollBy).not.toHaveBeenCalled()
        expect(isScrollPositionHeld()).toBe(false)
    })

    it('holds nothing for no element and ends an earlier hold', () => {
        heldRow(300)
        expect(isScrollPositionHeld()).toBe(true)
        holdScrollPosition(undefined)
        expect(isScrollPositionHeld()).toBe(false)
    })
})
