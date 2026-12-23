import { describe, expect, it } from 'vitest'
import { selectedBrowserProjects } from './browser-projects'

const BROWSERS = ['chromium', 'webkit', 'firefox', 'chrome', 'msedge']

describe('selectedBrowserProjects', () => {
    it.each<[string[], string[]]>([
        [['test', '--project=webkit', 'tests/signin.spec.ts'], ['webkit']],
        [['test', '--project', 'Firefox'], ['firefox']],
        [
            ['test', '--project', 'chromium', 'firefox'],
            ['chromium', 'firefox'],
        ],
        [['test', '--project', 'webkit', '--grep', 'signin'], ['webkit']],
        [['test', '--project=chromium', '--project=a11y'], ['chromium']],
        [['test', '--project=*'], BROWSERS],
        [
            ['test', '--project=chrom*'],
            ['chromium', 'chrome'],
        ],
        [['test', '--project=a11y'], []],
        [['test', 'tests/signin.spec.ts'], BROWSERS],
    ])('selects from %j', (argv, expected) => {
        expect(selectedBrowserProjects(argv, BROWSERS)).toEqual(expected)
    })
})
