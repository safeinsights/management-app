import { describe, it, expect, vi } from 'vitest'
import { db, insertTestOrg, insertTestUser, faker, testEmail } from '@/tests/unit.helpers'

const mockProdEnv = vi.hoisted(() => ({ value: false }))

vi.mock('./config', async (importOriginal) => {
    const original = await importOriginal<typeof import('./config')>()
    return {
        ...original,
        get PROD_ENV() {
            return mockProdEnv.value
        },
    }
})

import { syncUserToDatabase, syncUserToDatabaseWithConflictResolution } from './user-sync'
import { withTransaction } from '@/server/request-context'
import logger from '@/lib/logger'

describe('syncUserToDatabase', () => {
    it('should create new user when clerkId does not exist', async () => {
        const attrs = {
            clerkId: faker.string.alpha(10),
            firstName: 'Test',
            lastName: 'User',
            email: testEmail(),
        }

        const result = await db.transaction().execute(async (trx) => {
            return syncUserToDatabase(attrs, trx)
        })

        expect(result.id).toBeDefined()
        expect(result.emailConflictResolved).toBeUndefined()

        const user = await db.selectFrom('user').selectAll('user').where('id', '=', result.id).executeTakeFirstOrThrow()

        expect(user.clerkId).toBe(attrs.clerkId)
        expect(user.email).toBe(attrs.email)
        expect(user.firstName).toBe('Test')
        expect(user.lastName).toBe('User')
    })

    it('should create new user when metadataUserId is set but matches no existing user', async () => {
        const attrs = {
            clerkId: faker.string.alpha(10),
            firstName: 'Test',
            lastName: 'User',
            email: testEmail(),
            metadataUserId: faker.string.uuid(),
        }

        const result = await db.transaction().execute(async (trx) => {
            return syncUserToDatabase(attrs, trx)
        })

        expect(result.id).toBeDefined()
        expect(result.id).not.toBe(attrs.metadataUserId)

        const user = await db.selectFrom('user').selectAll('user').where('id', '=', result.id).executeTakeFirstOrThrow()
        expect(user.clerkId).toBe(attrs.clerkId)
        expect(user.email).toBe(attrs.email)
    })

    it('should update existing user when clerkId exists', async () => {
        const org = await insertTestOrg()
        const { user: existingUser } = await insertTestUser({ org })

        const attrs = {
            clerkId: existingUser.clerkId,
            firstName: 'Updated',
            lastName: 'Name',
            email: 'updated@test.com',
        }

        const result = await db.transaction().execute(async (trx) => {
            return syncUserToDatabase(attrs, trx)
        })

        expect(result.id).toBe(existingUser.id)
        expect(result.emailConflictResolved).toBeUndefined()

        const user = await db
            .selectFrom('user')
            .selectAll('user')
            .where('id', '=', existingUser.id)
            .executeTakeFirstOrThrow()

        expect(user.firstName).toBe('Updated')
        expect(user.lastName).toBe('Name')
        expect(user.email).toBe('updated@test.com')
    })

    it('should resolve email conflict by reassigning old user to new clerkId in non-production', async () => {
        const org = await insertTestOrg()
        const { user: existingUser } = await insertTestUser({ org })
        const originalEmail = existingUser.email!
        const newClerkId = faker.string.alpha(10)

        const attrs = {
            clerkId: newClerkId,
            firstName: 'New',
            lastName: 'User',
            email: originalEmail,
        }
        const warn = vi.spyOn(logger, 'warn')

        const result = await db.transaction().execute(async (trx) => {
            return syncUserToDatabase(attrs, trx)
        })

        // MANAGEMENT-APP-1JX6: the designed non-production path is not a Sentry warning.
        expect(warn).not.toHaveBeenCalled()
        expect(result.id).toBe(existingUser.id)
        expect(result.emailConflictResolved).toBeDefined()
        expect(result.emailConflictResolved?.previousUserId).toBe(existingUser.id)
        expect(result.emailConflictResolved?.email).toBe(originalEmail)

        const updatedUser = await db
            .selectFrom('user')
            .selectAll('user')
            .where('id', '=', existingUser.id)
            .executeTakeFirstOrThrow()

        expect(updatedUser.clerkId).toBe(newClerkId)
        expect(updatedUser.firstName).toBe('New')
        expect(updatedUser.lastName).toBe('User')
        expect(updatedUser.email).toBe(originalEmail)

        const userCount = await db
            .selectFrom('user')
            .select((eb) => eb.fn.count('id').as('count'))
            .where('email', '=', originalEmail)
            .executeTakeFirstOrThrow()

        expect(Number(userCount.count)).toBe(1)
    })

    it('should handle case-insensitive email matching for conflicts', async () => {
        const org = await insertTestOrg()
        const { user: existingUser } = await insertTestUser({ org })
        const newClerkId = faker.string.alpha(10)

        await db.updateTable('user').set({ email: 'Test@Example.COM' }).where('id', '=', existingUser.id).execute()

        const attrs = {
            clerkId: newClerkId,
            firstName: 'New',
            lastName: 'User',
            email: 'test@example.com',
        }

        const result = await db.transaction().execute(async (trx) => {
            return syncUserToDatabase(attrs, trx)
        })

        expect(result.id).toBe(existingUser.id)
        expect(result.emailConflictResolved).toBeDefined()
        expect(result.emailConflictResolved?.previousUserId).toBe(existingUser.id)

        const updatedUser = await db
            .selectFrom('user')
            .selectAll('user')
            .where('id', '=', existingUser.id)
            .executeTakeFirstOrThrow()

        expect(updatedUser.clerkId).toBe(newClerkId)
        expect(updatedUser.email).toBe('Test@Example.COM')
    })
})

describe('syncUserToDatabaseWithConflictResolution', () => {
    it('should call onConflictResolved callback when email conflict occurs', async () => {
        const org = await insertTestOrg()
        const { user: existingUser } = await insertTestUser({ org })

        const onConflictResolved = vi.fn()

        const attrs = {
            clerkId: faker.string.alpha(10),
            firstName: 'New',
            lastName: 'User',
            email: existingUser.email!,
        }

        await syncUserToDatabaseWithConflictResolution(attrs, onConflictResolved)

        expect(onConflictResolved).toHaveBeenCalledWith(existingUser.id)
    })

    it('should not call onConflictResolved when no conflict', async () => {
        const onConflictResolved = vi.fn()

        const attrs = {
            clerkId: faker.string.alpha(10),
            firstName: 'New',
            lastName: 'User',
            email: testEmail(),
        }

        await syncUserToDatabaseWithConflictResolution(attrs, onConflictResolved)

        expect(onConflictResolved).not.toHaveBeenCalled()
    })

    it('should handle callback errors gracefully', async () => {
        const org = await insertTestOrg()
        const { user: existingUser } = await insertTestUser({ org })

        const onConflictResolved = vi.fn().mockRejectedValue(new Error('Callback failed'))

        const attrs = {
            clerkId: faker.string.alpha(10),
            firstName: 'New',
            lastName: 'User',
            email: existingUser.email!,
        }

        await expect(syncUserToDatabaseWithConflictResolution(attrs, onConflictResolved)).resolves.toBeDefined()

        expect(onConflictResolved).toHaveBeenCalledWith(existingUser.id)
    })

    it("waits for an enclosing transaction's commit before calling onConflictResolved", async () => {
        const org = await insertTestOrg()
        const { user: existingUser } = await insertTestUser({ org })
        const onConflictResolved = vi.fn()
        const attrs = {
            clerkId: faker.string.alpha(10),
            firstName: 'New',
            lastName: 'User',
            email: existingUser.email!,
        }

        await withTransaction(db, async () => {
            await syncUserToDatabaseWithConflictResolution(attrs, onConflictResolved)
            expect(onConflictResolved).not.toHaveBeenCalled()
        })

        expect(onConflictResolved).toHaveBeenCalledWith(existingUser.id)
    })

    it('does not call onConflictResolved when the enclosing transaction rolls back', async () => {
        const org = await insertTestOrg()
        const { user: existingUser } = await insertTestUser({ org })
        const onConflictResolved = vi.fn()
        const attrs = {
            clerkId: faker.string.alpha(10),
            firstName: 'New',
            lastName: 'User',
            email: existingUser.email!,
        }

        await expect(
            withTransaction(db, async () => {
                await syncUserToDatabaseWithConflictResolution(attrs, onConflictResolved)
                throw new Error('outer rollback')
            }),
        ).rejects.toThrow('outer rollback')

        expect(onConflictResolved).not.toHaveBeenCalled()
        const user = await db
            .selectFrom('user')
            .select('clerkId')
            .where('id', '=', existingUser.id)
            .executeTakeFirstOrThrow()
        expect(user.clerkId).toBe(existingUser.clerkId)
    })
})

describe('syncUserToDatabase in production', () => {
    it('should throw an exception on email conflict in production', async () => {
        vi.resetModules()
        vi.doMock('./config', async (importOriginal) => {
            const original = await importOriginal<typeof import('./config')>()
            return {
                ...original,
                PROD_ENV: true,
            }
        })

        const { syncUserToDatabase: syncUserToDatabaseProd } = await import('./user-sync')

        const org = await insertTestOrg()
        const { user: existingUser } = await insertTestUser({ org })

        const attrs = {
            clerkId: faker.string.alpha(10),
            firstName: 'New',
            lastName: 'User',
            email: existingUser.email!,
        }

        await expect(
            db.transaction().execute(async (trx) => {
                return syncUserToDatabaseProd(attrs, trx)
            }),
        ).rejects.toThrow(/Email conflict during user sync/)
    })
})
