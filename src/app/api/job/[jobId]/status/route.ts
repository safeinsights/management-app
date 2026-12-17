import { NextResponse } from 'next/server'
import { wrapApiOrgAction } from '@/server/api-wrappers'
import { jobOrgId } from '@/server/db/latest-job'
import { apiRequestingOrg, currentDb } from '@/server/request-context'

const handler = async (req: Request, { params }: { params: Promise<{ jobId: string }> }) => {
    const org = apiRequestingOrg()
    const { jobId } = await params
    if (!jobId || !org) {
        return new NextResponse('Unauthorized', { status: 401 })
    }

    const status = await currentDb()
        .selectFrom('studyJob')
        .innerJoin('study', 'study.id', 'studyJob.studyId')
        .where('studyJob.id', '=', jobId)
        .where(jobOrgId, '=', org.id)
        .select('studyJob.currentStatus as status')
        .executeTakeFirst()

    if (!status) {
        return new NextResponse('Not found', { status: 404 })
    }

    return Response.json(status)
}

export const GET = wrapApiOrgAction(handler)
