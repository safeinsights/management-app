import type { PhasedStepNav, RawStudyState, ScreenDescriptor, StepNav } from '@/lib/study-screen'
import type { ResearcherFacingSource } from '@/server/fusion/code'
import type { SelectedStudy } from '@/server/actions/study.actions'

export type ScreenComponentProps = {
    descriptor: ScreenDescriptor
    study: SelectedStudy
    raw: RawStudyState
    orgSlug: string
    // Set when a researcher's code screen shows a source of a fusion study instead of the study's own code.
    source?: ResearcherFacingSource
    // Resolved once by the dispatcher from the nav table (OTTER-673); screens render it, never derive it.
    nav: StepNav
    // The same nav split for the security-key screens: only Previous while the outputs are locked.
    phasedNav: PhasedStepNav
}
