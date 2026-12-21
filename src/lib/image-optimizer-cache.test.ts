import { describe, expect, it, vi } from '@/tests/unit.helpers'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ImageOptimizerCache } from 'next/dist/server/image-optimizer'
import { imageConfigDefault } from 'next/dist/shared/lib/image-config'

vi.stubEnv('NEXT_SERVER_ACTIONS_ENCRYPTION_KEY', 'test-key')

const { default: nextConfig } = await import('../../next.config')

type OptimizerConfig = ConstructorParameters<typeof ImageOptimizerCache>[0]['nextConfig']

describe('image optimizer cache', () => {
    // The deployed server's filesystem is read-only, so any mkdir there rejects unhandled.
    it('never creates a cache directory', () => {
        const mkdir = vi.spyOn(fs.promises, 'mkdir')

        new ImageOptimizerCache({
            distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'next-image-')),
            nextConfig: {
                images: { ...imageConfigDefault, ...nextConfig.images },
                experimental: { isrFlushToDisk: true },
            } as OptimizerConfig,
        })

        expect(mkdir).not.toHaveBeenCalled()
    })
})
