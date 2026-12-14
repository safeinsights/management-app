import {
    Accordion,
    Badge,
    type BadgeProps,
    type ButtonProps,
    type ButtonVariant,
    Checkbox,
    Collapse,
    createTheme,
    CSSVariablesResolver,
    defaultVariantColorsResolver,
    DefaultMantineColor,
    DefaultMantineSize,
    Divider,
    HoverCard,
    Input,
    type InputProps,
    MantineColorsTuple,
    Modal,
    type ModalProps,
    Notification,
    PinInput,
    Radio,
    rem,
    Scroller,
    Table,
    Tabs,
    Typography,
    v8CssVariablesResolver,
    type VariantColorsResolver,
} from '@mantine/core'
import { buttonSizeVars, uiThemeComponents } from './components/ui/theme-components'
import {
    fontWeight,
    mantineColorOverrides,
    semanticColor,
    semanticCssVariables,
    typographyCssVariables,
} from './theme/tokens'

// Transcribed 1:1 from the "SI UI Component Library" Figma file, collection `color primitive`
// (read from Dev Mode → Variables). Every ramp is exactly ten shades indexed 0-9 — Figma defines
// no 950 step and no 50-900 naming. Do not add an eleventh entry: Mantine will happily emit
// --mantine-color-<name>-10 for it, and call sites start depending on a shade design never shipped.

const navy: MantineColorsTuple = [
    '#e6e9ef',
    '#ccd3df',
    '#99a6bf',
    '#677a9e',
    '#344d7e',
    '#01215e',
    '#011a4b',
    '#011438',
    '#000d26',
    '#000713',
]
const turquoise: MantineColorsTuple = [
    '#e6fafa',
    '#ccf6f5',
    '#99eceb',
    '#66e3e1',
    '#33d9d7',
    '#00d0cd',
    '#00a6a4',
    '#007d7b',
    '#005352',
    '#002a29',
]
const red: MantineColorsTuple = [
    '#fbeceb',
    '#f6d8d6',
    '#edb1ad',
    '#e48a84',
    '#db635b',
    '#d23c32',
    '#a83028',
    '#7e241e',
    '#541814',
    '#2a0c0a',
]
const green: MantineColorsTuple = [
    '#ecf4ee',
    '#d9e9dc',
    '#b3d4ba',
    '#8ebe97',
    '#68a975',
    '#429352',
    '#357642',
    '#285831',
    '#1a3b21',
    '#0d1d10',
]
const yellow: MantineColorsTuple = [
    '#fffae7',
    '#fbeed8',
    '#f7ddb1',
    '#f4cd89',
    '#f0bc62',
    '#ecab3b',
    '#bd892f',
    '#8e6723',
    '#5e4418',
    '#2f220c',
]
const blue: MantineColorsTuple = [
    '#e7f1fe',
    '#bddcff',
    '#94c6ff',
    '#6bb0ff',
    '#3d98ff',
    '#1482ff',
    '#006deb',
    '#0058bd',
    '#004594',
    '#00326b',
]
const purple: MantineColorsTuple = [
    '#eae8fc',
    '#d5d2f9',
    '#a7a0f3',
    '#7d73ed',
    '#4f42e6',
    '#291bc4',
    '#2317ab',
    '#19107a',
    '#100a4c',
    '#070524',
]
const grey: MantineColorsTuple = [
    '#f1f3f5',
    '#dadee1',
    '#c4c9cf',
    '#aab3bb',
    '#949ea9',
    '#7a8794',
    '#64707c',
    '#525c66',
    '#3d454c',
    '#2b3036',
]
const charcoal: MantineColorsTuple = [
    '#f8f9fa',
    '#d9d9d9',
    '#bfbfbf',
    '#a6a6a6',
    '#8c8c8c',
    '#737373',
    '#595959',
    '#404040',
    '#262626',
    '#0d0d0d',
]

type ExtendedCustomColors =
    | 'navy'
    | 'turquoise'
    | 'red'
    | 'green'
    | 'yellow'
    | 'blue'
    | 'purple'
    | 'grey'
    | 'charcoal'
    | DefaultMantineColor

type ExtendedCustomSpacing = 'xxs' | 'xxl' | DefaultMantineSize
type ExtendedCustomShadow = 'toast' | DefaultMantineSize

declare module '@mantine/core' {
    export interface MantineThemeColorsOverride {
        colors: Record<ExtendedCustomColors, MantineColorsTuple>
    }

    export interface MantineThemeSizesOverride {
        spacing: Record<ExtendedCustomSpacing, string>
        shadows: Record<ExtendedCustomShadow, string>
    }

    export interface ButtonProps {
        variant?: ButtonVariant | 'error'
    }
}

const variantColorResolver: VariantColorsResolver = (input) => {
    if (input.variant === 'error') {
        return {
            background: 'var(--mantine-color-error-filled)',
            hover: 'var(--mantine-color-error)',
            color: 'var(--mantine-color-white)',
            border: 'none',
        }
    }
    return defaultVariantColorsResolver(input)
}

// Figma collection `font-family`.
const fontFamilySans = '"Open Sans", -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'
const fontFamilyMono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace'

// Variants Mantine resolves to var(--mantine-color-<c>-light-hover) rather than a shade of the colour
// itself, so each needs brand/Light supplied explicitly.
const LIGHT_HOVER_VARIANTS: readonly ButtonVariant[] = ['outline', 'subtle', 'light']

// Mantine's own disabled rule reads these two variables, so overriding them on the button element
// repaints the disabled state without touching disabled inputs, checkboxes or radios. They have to
// travel as custom properties: `vars` reaches the DOM as an inline style, and an inline style cannot
// carry the :disabled pseudo-class a `styles` callback would need.
const DISABLED_VARS: Record<string, string> = {
    // surface/Disabled medium, text/Disabled
    '--mantine-color-disabled': grey[1],
    '--mantine-color-disabled-color': charcoal[6],
}

// A disabled ActionIcon is a pale glyph with no tile. Mantine's disabled rule reads these two
// variables, so the tile stays off and the glyph takes surface/Disabled medium.
export const actionIconVars = (): { root: Record<string, string> } => ({
    root: {
        '--mantine-color-disabled': 'transparent',
        '--mantine-color-disabled-color': grey[1],
    },
})

export const buttonVars = (_theme: unknown, props: ButtonProps): { root: Record<string, string> } => ({
    root: {
        ...DISABLED_VARS,
        ...buttonSizeVars(props.size),
        ...(LIGHT_HOVER_VARIANTS.some((variant) => variant === props.variant) ? { '--button-hover': navy[0] } : {}),
        // A text-only button keeps no tile when disabled, as with ActionIcon.
        ...(props.variant === 'transparent' ? { '--mantine-color-disabled': 'transparent' } : {}),
    },
})

// Figma puts the error row Spacing/xs below the input (OTTER-952); Mantine's offset is half that.
export const INPUT_ERROR_OFFSET = 'var(--mantine-spacing-xs)'

// Only the default variant takes the focus border: unstyled inputs, which Mantine also uses inside
// its own components, are meant to show none.
export const inputVars = (
    _theme: unknown,
    props: InputProps,
    ctx?: { offsetBottom?: boolean },
): { wrapper: Record<string, string> } => ({
    wrapper: {
        ...(ctx?.offsetBottom ? { '--input-margin-bottom': INPUT_ERROR_OFFSET } : {}),
        '--input-disabled-bg': semanticColor('surface.disabled.medium'),
        '--input-disabled-color': semanticColor('text.disabled'),
        ...(!props.variant || props.variant === 'default'
            ? { '--input-bd-focus': semanticColor('surface.selected') }
            : {}),
    },
})

// Header keeps its own inline padding so `padding={0}` can flush just the body, e.g. a file preview.
// Legal gates lead with the document name, so `legal` centers a large title with no tinted bar.
export const modalStyles = (_theme: unknown, props: ModalProps) => {
    const legal = props.variant === 'legal'
    return {
        header: {
            paddingInline: 'var(--mantine-spacing-xxl)',
            gap: 'var(--mantine-spacing-md)',
            ...(legal
                ? {
                      justifyContent: 'center',
                      paddingTop: 'var(--mantine-spacing-xxl)',
                      paddingBottom: 'var(--mantine-spacing-lg)',
                  }
                : { paddingBlock: 'var(--mantine-spacing-md)', backgroundColor: semanticColor('surface.sunken') }),
        },
        body: { padding: 'var(--mb-padding)', ...(legal ? { paddingTop: 0 } : {}) },
        close: {
            backgroundColor: semanticColor('icon.light'),
            color: semanticColor('text.white'),
            borderRadius: '100%',
            height: rem(16),
            width: rem(16),
            minHeight: rem(16),
            minWidth: rem(16),
        },
        // Mantine's line-height 1 crams a title that wraps in a narrow modal.
        title: {
            fontSize: legal ? 'var(--mantine-h3-font-size)' : 'var(--mantine-font-size-md)',
            fontWeight: fontWeight.bold,
            lineHeight: 'var(--si-line-height-heading)',
            ...(legal ? { textAlign: 'center' as const } : {}),
        },
    }
}

export const theme = createTheme({
    fontFamily: fontFamilySans,
    fontFamilyMonospace: fontFamilyMono,
    // Mantine 9 moved `medium` to 600; kept at the 8.x value so the upgrade changes no rendering.
    // Figma has no 500 weight, so a follow-up can drop this once design has reviewed the 600 look.
    fontWeights: { medium: '500' },
    headings: {
        fontFamily: fontFamilySans,
        // Figma collection `font-weight`: regular 400, semibold 600, bold 700. There is no 500.
        // Per-heading sizes are deliberately not set: the file's "Text styles" frame still carries
        // Carbon-era names and 140%/165% line heights that contradict the `line-height` collection
        // (1.2/1.35/1.5), so there is no composed heading style to transcribe. See OTTER-661.
        fontWeight: '700',
    },
    // Figma collection `font-size` supplies 10 12 14 16 18 20 22 26 34 40. Mantine's xs-xl and h3-h1
    // (its default 22/26/34, which `headings` leaves unset) cover all but 10 and 40, and `fz` must use
    // them; those two reach components as --si-font-size-* rather than as keys design never named.
    fontSizes: {
        xs: '0.75rem',
        sm: '0.875rem',
        md: '1rem',
        lg: '1.125rem',
        xl: '1.25rem',
    },
    variantColorResolver,
    colors: {
        navy,
        turquoise,
        red,
        green,
        yellow,
        blue,
        purple,
        grey,
        charcoal,
    },
    components: {
        // uiThemeComponents carries the Figma-transcribed Alert/TextInput overrides; it is spread
        // first so the app-specific entries below win on any shared key.
        ...uiThemeComponents,
        // No SI badge design uses Mantine's uppercase, bold default. Outline keeps its border colour but
        // takes text/Sub-labels, since a border shade like grey/5 is too faint for text. Badges never
        // truncate: Mantine's ellipsis cut dashboard status labels to "Pro…" in narrow columns. Mantine's
        // cursor: default would also land on badges that act as links or buttons.
        Badge: Badge.extend({
            defaultProps: { tt: 'none', fw: fontWeight.semibold },
            // Badge is polymorphic, so its props type omits what an `a` or click handler brings.
            styles: (_theme, props: BadgeProps & { onClick?: unknown; href?: unknown }) => ({
                root: {
                    minWidth: 'max-content',
                    ...(props.onClick || props.href ? { cursor: 'pointer' } : {}),
                },
            }),
            vars: (_theme, { variant }) => ({
                root: variant === 'outline' ? { '--badge-color': semanticColor('text.secondary') } : {},
            }),
        }),
        // Figma status/error/text-icon, on the asterisk alone: --mantine-color-error also paints
        // error messages and invalid-input borders. Reaches every Input.Wrapper asterisk, and
        // Radio.Group's, because Input.Label registers its styles under the InputWrapper name.
        // Input.Error does too, so the 14px error size (Figma, OTTER-880) also reaches standalone errors.
        // Every label is semibold with an xxs gap: Figma has no 500 weight.
        InputWrapper: Input.Wrapper.extend({
            styles: {
                required: { color: semanticColor('error.text') },
                label: { fontWeight: fontWeight.semibold, marginBottom: 'var(--mantine-spacing-xxs)' },
            },
            vars: () => ({
                label: {},
                description: {},
                error: { '--input-error-size': 'var(--mantine-font-size-sm)' },
                success: {},
            }),
        }),
        // Mantine fades disabled inputs to 0.6 opacity, which would wash the disabled tokens out.
        Input: Input.extend({
            vars: inputVars,
            styles: { input: { opacity: 1 } },
        }),
        // One default for every checkbox, so the signup consent box and the acknowledgement modals match.
        Checkbox: Checkbox.extend({
            defaultProps: { radius: 'xs', color: semanticColor('surface.selected') },
        }),
        // Same blue as the checkboxes, which share forms with radios (code-env-form).
        Radio: Radio.extend({
            defaultProps: { color: semanticColor('surface.selected') },
        }),
        // Mantine's digit boxes have a fixed width and never wrap, so a six-digit code overflows a phone-width
        // card. A flex basis instead of a width lets them shrink.
        PinInput: PinInput.extend({
            styles: { pinInput: { flex: '0 1 var(--pin-input-size)', width: 'auto', minWidth: 0 } },
        }),
        // Mantine paints the line from its own stock gray.3, which the lint rule cannot see.
        Divider: Divider.extend({
            defaultProps: { color: semanticColor('border.default') },
        }),
        // Every hover card only describes its target: tooltip gives it aria-describedby, not popover ARIA.
        HoverCard: HoverCard.extend({ defaultProps: { role: 'tooltip' } }),
        // In activity mode Collapse changes its element tree once reduced motion resolves after
        // hydration, which remounts its children and drops their state, such as a selected code file.
        Collapse: Collapse.extend({ defaultProps: { keepMountedMode: 'display-none' } }),
        // Legal documents wrap long URLs and words instead of widening their box. Unlike `break-word`,
        // `anywhere` also shrinks the min-content width the autosized scroll area sizes to.
        Typography: Typography.extend({
            styles: (_theme, props) => (props.variant === 'legal' ? { root: { overflowWrap: 'anywhere' } } : {}),
        }),
        // The header tint is 50% alpha, so a pinned header lays it over white; the clip hides the gap band
        // (globals.css) at rest.
        Table: Table.extend({
            defaultProps: {
                stickyHeaderOffset: 'calc(var(--app-shell-header-offset, 0rem) + var(--mantine-spacing-xl))',
            },
            styles: (_theme, props) => ({
                table: props.stickyHeader ? { overflow: 'clip' } : {},
                th: props.stickyHeader
                    ? {
                          backgroundColor: semanticColor('surface.raised'),
                          backgroundImage: `linear-gradient(${semanticColor('surface.tableheader')}, ${semanticColor('surface.tableheader')})`,
                      }
                    : { backgroundColor: semanticColor('surface.tableheader') },
            }),
        }),
        ActionIcon: {
            vars: actionIconVars,
        },
        // Button geometry comes from buttonSizeVars, its colours from OTTER-761's buttonVars — one
        // `vars` function, because Mantine only calls one per component.
        Button: {
            defaultProps: {
                radius: 'xs',
            },
            vars: buttonVars,
        },
        Modal: Modal.extend({
            // Mantine's CloseButton ships with no accessible name.
            defaultProps: { padding: 'xxl', closeButtonProps: { 'aria-label': 'Close' } },
            styles: modalStyles,
        }),
        // Figma pads accordion content 24/16; Mantine's content box is only reachable through styles.
        Accordion: Accordion.extend({
            styles: { content: { padding: 'var(--mantine-spacing-lg) var(--mantine-spacing-md)' } },
        }),
        // Figma puts 32px between a tab strip and its panel's card.
        TabsPanel: Tabs.Panel.extend({ defaultProps: { pt: 'xl' } }),
        // Figma "Tabs solid- pills": the tabs sit flush on one sunken strip.
        Tabs: Tabs.extend({
            styles: (_theme, props) =>
                props.variant === 'pills' ? { list: { gap: 0, backgroundColor: semanticColor('surface.sunken') } } : {},
        }),
        // Figma draws scroll controls as solid squares the height of a tab, not Mantine's gradient fade.
        Scroller: Scroller.extend({
            defaultProps: { controlSize: rem(40) },
            styles: {
                control: {
                    justifyContent: 'center',
                    background: semanticColor('surface.sunken'),
                    color: semanticColor('icon.dark'),
                    borderRadius: 'var(--mantine-radius-xs)',
                },
                // Keeps an item scrolled into view by keyboard focus clear of the control overlaying the edge.
                container: { scrollPaddingInline: 'var(--scroller-control-size)' },
            },
        }),
        Notification: Notification.extend({
            // Mantine's CloseButton ships no accessible name and its icon has no <title>, so every
            // toast would otherwise present an unlabelled dismiss control. Matches the Modal default.
            defaultProps: { closeButtonProps: { 'aria-label': 'Close' } },
            styles: {
                root: {
                    borderRadius: 'var(--mantine-radius-sm)',
                    padding: 'var(--mantine-spacing-sm) var(--mantine-spacing-md)',
                    gap: 'var(--mantine-spacing-md)',
                    backgroundColor: semanticColor('surface.popover'),
                    boxShadow: 'var(--mantine-shadow-toast)',
                },
                // Figma draws the glyph itself at 32px with only the row gap around it; Mantine's slot
                // adds a 28px disc and its own margins, as does the body.
                icon: { width: rem(32), height: rem(32), marginInlineEnd: 0, backgroundColor: 'transparent' },
                body: { marginInlineEnd: 0 },
                title: { color: semanticColor('text.primary'), fontWeight: fontWeight.bold },
                // pre-line keeps reportError's break before "Reference:"; anywhere wraps a long id
                // instead of Mantine's ellipsis cutting it off.
                description: {
                    color: semanticColor('text.secondary'),
                    whiteSpace: 'pre-line',
                    overflowWrap: 'anywhere',
                },
                closeButton: { color: semanticColor('icon.dark') },
            },
        }),
        // The toast container. Order and gap live in globals.css, on the wrapper div Mantine adds; the
        // margin reset stops Mantine's sibling margin-top adding to that gap.
        Notifications: {
            styles: {
                notification: { marginTop: 0 },
            },
        },
    },
    // brand/default is navy/5 and brand/hover navy/6, so primaryShade 5 makes Mantine resolve the
    // filled variant and its hover straight off the brand ramp.
    primaryShade: 5,
    respectReducedMotion: true,
    primaryColor: 'navy',
    // Mantine 9 defaults to md (8px); icon-only buttons and other radius-less components were 4px.
    defaultRadius: 'sm',
    // Figma collection `Brand` > Spacing and Corner-radius.
    spacing: {
        xxs: '0.25rem',
        xs: '0.5rem',
        sm: '0.75rem',
        md: '1rem',
        lg: '1.5rem',
        xl: '2rem',
        xxl: '2.5rem',
    },
    radius: {
        xs: '0.125rem',
        sm: '0.25rem',
        md: '0.5rem',
        lg: '1rem',
        xl: '2rem',
    },
    // Figma collection `Brand` > Shadow, composed from its blur/spread/position/opacity variables.
    // The file defines no shadow colour, so these compose over black. Note xs blur (3) is larger
    // than sm (2) in Figma itself — transcribed faithfully, flagged for design.
    shadows: {
        xs: '0 1px 3px rgba(0, 0, 0, 0.05)',
        sm: '0 1px 2px rgba(0, 0, 0, 0.1)',
        md: '0 4px 6px rgba(0, 0, 0, 0.1)',
        lg: '0 10px 15px rgba(0, 0, 0, 0.15)',
        xl: '0 20px 25px rgba(0, 0, 0, 0.2)',
        // OTTER-746's toast elevation, which none of the steps above matches.
        toast: '0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -4px rgba(0, 0, 0, 0.1)',
    },
})

export const cssVariablesResolver: CSSVariablesResolver = (theme) => {
    // Every --si-* variable comes from src/theme/tokens.ts, which is also what components read
    // through semanticColor(). One definition, two consumers.
    const overrides = mantineColorOverrides(theme)
    // Mantine 9 resolves every ramp's `light` variant from shades 1/2/9; the 8.x resolver keeps the
    // primary-shade alpha and text colour the subtle buttons and badges were designed against.
    const v8 = v8CssVariablesResolver(theme)
    return {
        variables: { ...v8.variables, ...semanticCssVariables(theme), ...typographyCssVariables },
        light: { ...v8.light, ...overrides },
        dark: { ...v8.dark, ...overrides },
    }
}
