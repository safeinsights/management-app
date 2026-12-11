import { vi } from 'vitest'

// happy-dom's ResizeObserver never calls back. With this fake a test fires the observers watching
// document.body itself, the way a layout change after a commit would.
export const stubResizeObserver = () => {
    const observers: FakeResizeObserver[] = []

    class FakeResizeObserver {
        callback: ResizeObserverCallback
        targets = new Set<Element>()
        constructor(callback: ResizeObserverCallback) {
            this.callback = callback
            observers.push(this)
        }
        observe(target: Element) {
            this.targets.add(target)
        }
        unobserve(target: Element) {
            this.targets.delete(target)
        }
        disconnect() {
            this.targets.clear()
        }
    }

    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    return {
        fireBodyResize: () => {
            for (const observer of observers) {
                if (observer.targets.has(document.body)) {
                    observer.callback([], observer as unknown as ResizeObserver)
                }
            }
        },
    }
}

// Only the scroll hold scrolls with 'instant'; revealing a row uses 'smooth' or 'auto'.
export const spyOnInstantScrolls = () => {
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    return () =>
        scrollBy.mock.calls
            .map(([options]) => options as ScrollToOptions | undefined)
            .filter((options) => options?.behavior === 'instant')
}
