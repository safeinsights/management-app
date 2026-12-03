import { describe, expect, it } from '@/tests/unit.helpers'
import { throwOnClerkError } from './logic'

describe('throwOnClerkError', () => {
    it('resolves when the call returns no error', async () => {
        await expect(throwOnClerkError(Promise.resolve({ error: null }))).resolves.toBeUndefined()
    })

    it('rejects with the returned error object unchanged', async () => {
        const error = { errors: [{ code: 'form_code_incorrect', message: 'Incorrect code' }] }

        await expect(throwOnClerkError(Promise.resolve({ error }))).rejects.toBe(error)
    })
})
