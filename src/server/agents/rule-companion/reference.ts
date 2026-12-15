// A Semgrep syntax reference in our own words, for the version the runner pins
// (services/semgrep-runner/requirements.in). Claude reads one topic at a time.

export const REFERENCE_TOPICS = [
    'rule-structure',
    'pattern-syntax',
    'pattern-operators',
    'taint-mode',
    'fixture-tests',
    'this-app',
    'troubleshooting',
] as const
export type ReferenceTopic = (typeof REFERENCE_TOPICS)[number]

const RULE_STRUCTURE = `# Rule structure

A rule file is YAML with one top-level key, \`rules\`, that holds a list of rules.

Required for each rule:
- \`id\`: unique in the ruleset. Lower case words joined with hyphens. Fixture annotations and findings use it.
- \`message\`: what was found and what the reviewer should check. It can name metavariables (\`$FUNC\`).
- \`severity\`: \`ERROR\`, \`WARNING\` or \`INFO\` (see the topic this-app).
- \`languages\`: a list, for example \`[r]\`, \`[python]\`, \`[r, python]\`, \`[regex]\` or \`[generic]\`.
- one matcher: \`pattern\`, \`patterns\`, \`pattern-either\` or \`pattern-regex\`. A taint rule has \`mode: taint\`
  with \`pattern-sources\` and \`pattern-sinks\` instead.

Optional:
- \`metadata\`: any map (category, references, owner). It does not change matching.
- \`paths\`: \`include\` and \`exclude\` lists of glob patterns for the files the rule runs on.
- \`options\`: matching switches, for example \`symbolic_propagation: true\` or \`generic_ellipsis_max_span: 0\`.
- \`fix\`: replacement text for a match. \`min-version\` / \`max-version\`: Semgrep versions the rule supports.

Example:

rules:
  - id: shell-command
    message: The code runs a shell command. Check what the command does.
    severity: WARNING
    languages: [r]
    pattern-either:
      - pattern: system(...)
      - pattern: system2(...)

\`languages: [regex]\` is for a rule that has only \`pattern-regex\`: it reads every file as text.
\`languages: [generic]\` matches text with \`...\` and metavariables, for a file type that has no parser.`

const PATTERN_SYNTAX = `# Pattern syntax

A pattern is code in the language of the rule. Semgrep matches it against the parsed code, not against
the text, so spacing, line breaks and comments do not matter. A pattern can match a whole expression or
a part of a larger one.

Ellipsis \`...\` matches a sequence of zero or more items:
- arguments: \`f(...)\` any call of f, \`f($X, ...)\` first argument captured, \`f(..., key = $V, ...)\`
  a named argument in any position.
- statements: a line with only \`...\` between two statements matches any statements between them.
- strings: \`"..."\` matches any string literal.
- bodies: \`function(...) { ... }\`, \`if ($COND) { ... }\`.

Metavariables match one item and give it a name:
- The name starts with \`$\` and has only upper case letters, digits and underscore: \`$X\`, \`$FUNC\`,
  \`$ARG_1\`. \`$x\` and \`$some_name\` are not metavariables.
- The same metavariable twice in a rule must match the same code both times: \`$X == $X\`.
- \`$_\` matches anything and does not have to match the same code each time.
- \`"$S"\` matches a string literal and captures its content, without the quotes. \`$S\` alone captures
  the whole expression.
- \`$...ARGS\` captures a sequence, for example all arguments: \`f($...ARGS)\`.

Deep expression operator: \`<... $X ...>\` matches when the inner pattern is anywhere inside the
expression, at any depth. Example: \`if (<... is.na($V) ...>) { ... }\`.

Equivalences: in Python, Semgrep follows import aliases (\`import subprocess as sp; sp.run(...)\`
matches \`subprocess.run(...)\`) and simple constants (\`x = "a"; f(x)\` can match \`f("a")\`). Do
not count on either in R: put the case in a fixture.

Write a pattern of more than one line with the YAML block style:

    pattern: |
      $CON <- dbConnect(...)
      ...
      dbGetQuery($CON, $SQL)`

const PATTERN_OPERATORS = `# Pattern operators

- \`pattern\`: one pattern.
- \`patterns\`: a list where every entry must hold (AND). It needs at least one positive entry
  (\`pattern\`, \`pattern-either\`, \`pattern-inside\` or \`pattern-regex\`): filters alone match nothing.
- \`pattern-either\`: a list where one entry must match (OR).
- \`pattern-not\`: drops a match that equals this pattern.
- \`pattern-inside\`: keeps a match only when it is inside code that matches this pattern.
- \`pattern-not-inside\`: drops a match that is inside code that matches this pattern.
- \`pattern-regex\`: a PCRE2 regular expression on the file text, in multiline mode. It also matches
  inside comments and strings. A named group \`(?<NAME>...)\` with an upper case name becomes the
  metavariable \`$NAME\`.
- \`pattern-not-regex\`: drops a match that overlaps this regular expression.
- \`metavariable-regex\`: keeps a match only when the metavariable's text matches. Keys: \`metavariable\`
  and \`regex\`. The regex is anchored at the start of the text: begin with \`.*\` to match in the middle.
  For \`$S\` bound to a string literal the text includes the quotes; for \`"$S"\` it does not.
- \`metavariable-pattern\`: the metavariable's code must match a nested \`pattern\`, \`patterns\` or
  \`pattern-either\`. With \`language: generic\` (or another language) it matches the content of a string.
- \`metavariable-comparison\`: \`metavariable\` and \`comparison\`, a Python-like expression such as
  \`$N > 1024\` or \`int($MODE) > 0o600\`.
- \`focus-metavariable\`: reports the code of one metavariable, not the whole match. Use it so that the
  finding is on the line that matters.

Example:

    patterns:
      - pattern: $FUNC($URL, ...)
      - metavariable-regex:
          metavariable: $FUNC
          regex: '^(download\\.file|GET|POST|curl_fetch_memory)$'
      - pattern-not: $FUNC("...", ...)
      - focus-metavariable: $URL

In YAML, put a regex in single quotes, or use a block (\`regex: |\`), so that a backslash stays a backslash.`

const TAINT_MODE = `# Taint mode

A taint rule reports data that flows from a source to a sink. It follows the data inside one function,
or inside the top-level code of one file, and not across functions or files.

    rules:
      - id: env-value-in-shell
        message: A value from the environment reaches a shell command.
        severity: WARNING
        languages: [python]
        mode: taint
        pattern-sources:
          - pattern: os.environ.get(...)
          - pattern: os.environ[...]
        pattern-sinks:
          - pattern: subprocess.run(...)
          - pattern: os.system(...)
        pattern-sanitizers:
          - pattern: shlex.quote(...)

- \`pattern-sources\` and \`pattern-sinks\` are required lists. Each entry is a pattern formula: \`pattern\`,
  \`patterns\`, \`pattern-either\`, \`pattern-regex\`.
- \`pattern-sanitizers\` (optional) stops the flow through code that matches.
- \`pattern-propagators\` (optional) adds a flow that Semgrep does not see itself. Keys: \`pattern\`, \`from\`
  and \`to\` (two metavariables of the pattern).
- Use \`focus-metavariable\` in a sink to say which argument is dangerous.

Use taint mode only when a plain pattern cannot express the rule: it is slower, and the R support for it
is weaker than for Python. Test it with both a flow that must match and a cleaned flow that must not.`

const FIXTURE_TESTS = `# Fixture tests

A fixture is a code file with comments that say where a rule must and must not match. The annotation is
a comment on the line directly above the code line:

    # ruleid: shell-command
    system("ls")

    # ok: shell-command
    print("system")

- \`ruleid: <rule id>\`: the next line must have a finding of this rule.
- \`ok: <rule id>\`: the next line must not have one. Use it for code that looks like a match.
- \`todoruleid: <rule id>\` / \`todook: <rule id>\`: a known gap. The test does not fail on these lines.
- For more than one rule on a line, list the ids with commas: \`# ruleid: rule-a, rule-b\`.
- A finding is counted on the first line of the match. For a call of several lines, put the annotation
  above its first line. \`focus-metavariable\` moves the reported line.

A check passes when the lines that the rule reported are equal to the expected lines. A finding of the
rule on a line with no annotation fails the check too, so annotate every match in the fixture.

Pairing in this app: \`rules/<name>.yaml\` is tested with \`tests/<name>.<any extension>\` and with every
file under \`tests/<name>/\`. A test file with no rule of the same name is only scanned: it gives findings
but no checks. A rule file with no checks does not pass.

Notebooks (\`.Rmd\`, \`.qmd\`, \`.ipynb\`): the scan reads their code cells, so findings show, but the
fixture test reads the notebook file as it is and gives no checks for R or Python rules. Put \`ruleid\`
and \`ok\` cases in \`.R\` or \`.py\` files.`

const THIS_APP = `# How this app runs Semgrep

Targets: R and Python code that researchers submit. Before the scan, the runner takes the code cells
out of \`.Rmd\`, \`.rmarkdown\`, \`.qmd\` and \`.ipynb\` files and scans them as R or Python, with the
line numbers of the notebook. \`.Rprofile\` and \`Rprofile.site\` are scanned as R.

Severity: use \`ERROR\`, \`WARNING\` or \`INFO\`. The app reads these names. \`ERROR\` and \`WARNING\`
findings are the ones a reviewer must look at, and the publish gate refuses them on legitimate code.
\`INFO\` findings are listed and gate nothing.

No suppression: \`nosemgrep\` comments in submitted code are ignored, and so are \`.semgrepignore\` and
\`.gitignore\` files. A rule cannot count on a comment to skip code.

R notes:
- The R parser is less complete than the Python one. Prefer simple call patterns such as \`system(...)\`.
- Do not assume that \`fn(...)\` also matches \`pkg::fn(...)\`: cover both with \`pattern-either\`,
  and put both in the fixture.
- Do not assume that \`x <- f()\` and \`x = f()\` match the same pattern. When an assignment matters,
  put both forms in the fixture.
- When R code does not parse, or a pattern cannot express the case, use \`pattern-regex\`.

The publish gate (the admin runs it at publish, you cannot) has four checks:
1. integrity: the version holds exactly the files that it lists.
2. rules: every rule file is valid (\`semgrep --validate\`).
3. fixtures: every fixture check passes.
4. coverage: in a fixture that has section headers (\`# --- 1. Title\`), each numbered section above the
   line \`Legitimate research code\` has at least one finding, and no \`ERROR\` or \`WARNING\` finding is
   below that line or anywhere in \`tests/corpus/\`. A fixture with section headers and no such line fails.

So a new rule needs a \`ruleid\` case, and it must stay quiet on \`tests/corpus/\` and on the legitimate
code part of each fixture. run_tests scans all of these files: read its findings for them.`

const TROUBLESHOOTING = `# Troubleshooting

No finding where one is expected:
- \`languages\` does not include the language of the file. The file extension decides the language.
- The pattern is more exact than the code: add \`...\` for other arguments, and remember named arguments.
- \`metavariable-regex\` is anchored at the start. \`regex: password\` does not match \`db_password\`;
  \`regex: .*password\` does.
- A string metavariable: \`$S\` includes the quotes, \`"$S"\` does not.
- The code is a namespaced call (\`pkg::fn\`) or a method call that the pattern does not cover.
- The fixture is not paired with the rule file (see fixture-tests), so there is a finding but no check.

A finding where none is expected:
- Add a \`pattern-not\` or \`pattern-not-inside\` for the safe form, and an \`ok\` case that proves it.
- \`pattern-regex\` also matches in comments and strings. Use a code pattern when the parser can read it.

A fixture check fails although the finding looks right:
- The annotation is not on the line directly above the first line of the match.
- The rule id in the annotation is not the \`id\` of the rule.
- The rule matches another line of the fixture that has no annotation.

Errors:
- "Invalid rule schema" or a YAML error: check indentation, a missing required key, or a pattern that
  holds \`: \` or starts with a special character without quotes. Use the block style (\`pattern: |\`).
- A pattern parse error: the pattern is not valid code in the rule's language. A metavariable in a place
  where the language allows no expression is a common cause.
- A rule with a parse error or a timeout on a file leaves the scan partial: fix it before you trust
  "no findings".`

const REFERENCE: Record<ReferenceTopic, string> = {
    'rule-structure': RULE_STRUCTURE,
    'pattern-syntax': PATTERN_SYNTAX,
    'pattern-operators': PATTERN_OPERATORS,
    'taint-mode': TAINT_MODE,
    'fixture-tests': FIXTURE_TESTS,
    'this-app': THIS_APP,
    troubleshooting: TROUBLESHOOTING,
}

export const semgrepReference = (topic: ReferenceTopic) => REFERENCE[topic]
