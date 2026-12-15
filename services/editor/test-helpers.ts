import { CompiledQuery } from 'kysely'
import { db } from '../../tests/unit.helpers'
import type { DbQuery } from './auth.ts'

// The editor service talks to Postgres through a bare pg-style query; run it on the test database.
export const pgQuery: DbQuery = {
    async query<T extends Record<string, unknown>>(text: string, values?: unknown[]) {
        const result = await db.executeQuery<T>(CompiledQuery.raw(text, values))
        return { rows: result.rows, rowCount: Number(result.numAffectedRows ?? 0) }
    },
}
