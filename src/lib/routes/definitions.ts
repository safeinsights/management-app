import { z } from 'zod'
import type { Route } from 'next'
import { makeRoute, withQuery } from './builder'
import { safeRedirectUrl } from '@/lib/utils'
import { rulesetVersionSchema } from '../../../services/semgrep-runner/protocol'

export const OrgParams = z.object({
    orgSlug: z.string().min(1, 'Organization slug is required'),
})

export const StudyParams = z.object({
    orgSlug: z.string().min(1, 'Organization slug is required'),
    studyId: z.uuid('Study ID must be a valid UUID'),
})

export const NoParams = z.object({})

export const SemgrepRulesetVersionParams = z.object({ version: rulesetVersionSchema })

export const StudyIdParams = z.object({
    studyId: z.uuid('Study ID must be a valid UUID'),
})

export const InviteParams = z.object({
    inviteId: z.uuid('Invite ID must be a valid UUID'),
})

export const DashboardSearchParams = z.object({
    skip: z.string().optional(),
    decline: z.string().optional(),
})

export const RedirectSearchParams = z.object({
    redirect_url: z
        .string()
        .optional()
        .transform((val) => (val ? safeRedirectUrl(val, '/' as Route) : undefined)),
})

export const InviteSearchParams = z.object({
    invite_id: z.uuid().optional(),
    redirect_url: z
        .string()
        .optional()
        .transform((val) => (val ? safeRedirectUrl(val, '/' as Route) : undefined)),
})

// The edit page a researcher stepped back from, so the page it lands on can step forward to it again
// (OTTER-673). It lasts one hop: nothing passes it on.
const NavOriginParam = z.enum(['edit-code'])
export type NavOrigin = z.infer<typeof NavOriginParam>

const StudyNavParams = StudyParams.extend({ from: NavOriginParam.optional() })

// An unknown origin is dropped rather than rejected, so a stale or hand-edited URL never errors.
export const StudyNavSearchParams = z.object({ from: NavOriginParam.optional().catch(undefined) })

// Route typing approach: https://www.flightcontrol.dev/blog/fix-nextjs-routing-to-have-full-type-safety
export const Routes = {
    home: '/' as Route,

    dashboard: '/dashboard' as Route,

    about: '/about' as Route,

    notFound: '/404' as Route,

    editorDemo: '/editor-demo' as Route,

    orgDashboard: makeRoute(({ orgSlug }) => `/${orgSlug}/dashboard`, OrgParams),

    studyRequest: makeRoute(({ orgSlug }) => `/${orgSlug}/study/request`, OrgParams),

    studyView: makeRoute(({ orgSlug, studyId }) => `/${orgSlug}/study/${studyId}/view`, StudyParams),

    // 404s until the code step is reached; /view resolves to results once decided.
    studyViewCode: makeRoute(({ orgSlug, studyId }) => `/${orgSlug}/study/${studyId}/view/code`, StudyParams),

    studyEdit: makeRoute(({ orgSlug, studyId }) => `/${orgSlug}/study/${studyId}/edit`, StudyParams),

    studyReview: makeRoute(({ orgSlug, studyId }) => `/${orgSlug}/study/${studyId}/review`, StudyParams),

    // Reviewer counterpart to studyViewCode.
    studyReviewCode: makeRoute(({ orgSlug, studyId }) => `/${orgSlug}/study/${studyId}/review/code`, StudyParams),

    studyReviewProposal: makeRoute(
        ({ orgSlug, studyId }) => `/${orgSlug}/study/${studyId}/review/proposal`,
        StudyParams,
    ),

    studyCode: makeRoute(({ orgSlug, studyId }) => `/${orgSlug}/study/${studyId}/code`, StudyParams),

    // The MicroVM IDE launch tab (src/app/ide). No org slug, so 'ide' is in paths.ts NON_ORG_PREFIXES.
    ide: makeRoute(({ studyId }) => `/ide/${studyId}`, StudyIdParams),

    studyResubmit: makeRoute(({ orgSlug, studyId }) => `/${orgSlug}/study/${studyId}/resubmit`, StudyParams),

    studyEditAndResubmit: makeRoute(
        ({ orgSlug, studyId }) => `/${orgSlug}/study/${studyId}/edit-and-resubmit`,
        StudyParams,
    ),

    // Split by role so a dual-role user's flow comes from the URL, not a guess.
    studyResearcherAgreements: makeRoute(
        ({ orgSlug, studyId }) => `/${orgSlug}/study/${studyId}/agreements/researcher`,
        StudyParams,
    ),

    studyReviewerAgreements: makeRoute(
        ({ orgSlug, studyId }) => `/${orgSlug}/study/${studyId}/agreements/reviewer`,
        StudyParams,
    ),

    studyProposal: makeRoute(({ orgSlug, studyId }) => `/${orgSlug}/study/${studyId}/proposal`, StudyParams),

    studySubmitted: makeRoute(
        ({ orgSlug, studyId, from }) => withQuery(`/${orgSlug}/study/${studyId}/submitted`, { from }),
        StudyNavParams,
    ),

    researcherProfileView: makeRoute(
        ({ orgSlug, studyId, userId }) => withQuery(`/${orgSlug}/study/${studyId}/researcher-profile`, { userId }),
        StudyParams.extend({ userId: z.string().optional() }),
    ),

    accountAgreements: '/account/agreements' as Route,

    accountKeys: '/account/keys' as Route,

    accountMfa: '/account/mfa' as Route,

    accountMfaApp: '/account/mfa/app' as Route,

    accountMfaSms: '/account/mfa/sms' as Route,

    accountResetPassword: '/account/reset-password' as Route,

    accountSignin: '/account/signin' as Route,

    accountInvitation: makeRoute(({ inviteId }) => `/account/invitation/${inviteId}`, InviteParams),

    accountInvitationSignup: makeRoute(({ inviteId }) => `/account/invitation/${inviteId}/signup`, InviteParams),

    accountInvitationJoinTeam: makeRoute(({ inviteId }) => `/account/invitation/${inviteId}/join-team`, InviteParams),

    accountInvitationLinkEmail: makeRoute(({ inviteId }) => `/account/invitation/${inviteId}/link-email`, InviteParams),

    researcherStudies: '/researcher/studies' as Route,

    researcherProfile: '/researcher/profile' as Route,

    userKey: '/user-key' as Route,

    legal: '/legal' as Route,

    // Public, so an invitee can read them before an account exists.
    termsOfService: '/terms-of-service' as Route,

    privacyNotice: '/privacy-notice' as Route,

    support: '/support' as Route,

    adminSettings: makeRoute(({ orgSlug }) => `/${orgSlug}/admin/settings`, OrgParams),
    adminTeam: makeRoute(({ orgSlug }) => `/${orgSlug}/admin/team`, OrgParams),
    adminLegal: makeRoute(({ orgSlug }) => `/${orgSlug}/admin/legal`, OrgParams),

    adminSafeinsights: '/admin/safeinsights' as Route,

    adminSafeinsightsLegal: '/admin/safeinsights/legal' as Route,

    adminSafeinsightsSemgrepRules: '/admin/safeinsights/semgrep-rules' as Route,
    adminSafeinsightsSemgrepRuleVersion: makeRoute(
        ({ version }) => `/admin/safeinsights/semgrep-rules/${version}`,
        SemgrepRulesetVersionParams,
    ),
} as const

export const ExternalLinks = {
    dataCatalog: 'https://dev-docs.sandbox.safeinsights.org/data-catalog/',
    resourceCenter: 'https://dev-docs.sandbox.safeinsights.org/data-organizations/',
    // Empty-state links on the study tables (OTTER-617); reviewProcess shares resourceCenter's page today.
    studyLifecycle: 'https://dev-docs.sandbox.safeinsights.org/researchers/start-here/study-lifecycle/',
    reviewProcess: 'https://dev-docs.sandbox.safeinsights.org/data-organizations/',
} as const

/**
 * Extract the parameter type from a route
 *
 * @example
 * ```ts
 * type StudyRouteParams = RouteParams<typeof Routes.studyView>
 * //   ^? { orgSlug: string; studyId: string }
 * ```
 */
export type RouteParams<T> = T extends { parse: (params: unknown) => infer P } ? P : never
