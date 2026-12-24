//! poly CLI: `fmt` (batch, in-place, `--check` for CI), `check` (external +
//! embedded linters), `tools` (managed downloads), `bench`, `lsp`.
//!
//! Exit codes: 0 clean, 1 diffs/violations found, 2 errors.

mod batch;
mod coverage;
mod fmt;
mod git;
mod lsp;
mod navigate;
mod report;
mod settings;
mod usage;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use anyhow::{bail, Context, Result};
use poly_core::diag::{FailOn, Fix, Severity};
use poly_core::{Hidden, Ignores, Scope, Walk};
use poly_tools::run::FileIssue;
use rayon::prelude::*;
use report::Format;

/// The parsers recurse once per level of nesting, and an overflow ends the
/// process: every open file loses its diagnostics with the daemon. Reserved
/// address space, not memory.
const STACK: usize = 256 << 20;

fn main() {
    let worker = std::thread::Builder::new()
        .stack_size(STACK)
        .spawn(|| match run() {
            Ok(code) => code,
            Err(err) => {
                eprintln!("error: {err:#}");
                2
            }
        })
        .expect("a thread to work on");
    std::process::exit(worker.join().unwrap_or(101));
}

fn run() -> Result<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // Before --help and --version: its arguments are git's, passed through
    // verbatim, and a ref named `-h` is not a question for poly.
    if args.first().is_some_and(|cmd| cmd == "git") {
        return Ok(git::run(&args[1..]));
    }
    // Answered wherever they appear. Someone typing `poly fmt --help` is
    // asking the same question as `poly --help`, and split_flags rejecting it
    // as an unknown flag would be a joke at their expense.
    if args.iter().any(|a| a == "--help" || a == "-h") {
        print!("{}", usage::text(usage::detect()));
        return Ok(0);
    }
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("poly {}", env!("CARGO_PKG_VERSION"));
        return Ok(0);
    }
    let cmd = args.first().cloned().unwrap_or_default();
    let rest: Vec<String> = args.into_iter().skip(1).collect();
    match cmd.as_str() {
        "fmt" => cmd_fmt(&split_flags("fmt", &rest)?),
        "check" => cmd_check(&split_flags("check", &rest)?),
        "minify" => cmd_minify(&split_flags("minify", &rest)?),
        "tools" => cmd_tools(&rest),
        "config" => cmd_config(&rest),
        "deadcode" => cmd_deadcode(&rest),
        "bench" => {
            let path = rest.first().context("usage: poly bench <file> [iters]")?;
            let iters: usize = rest.get(1).map_or(Ok(50), |s| s.parse())?;
            bench(Path::new(path), iters)?;
            Ok(0)
        }
        "lsp" => {
            lsp::run()?;
            Ok(0)
        }
        // Usage is the answer here too, but this is a mistake rather than a
        // question: stderr and a non-zero exit, so a script that typo'd the
        // subcommand fails instead of quietly succeeding.
        other => {
            if !other.is_empty() {
                eprintln!("error: unknown command: {other}");
            }
            eprint!("{}", usage::text(usage::detect()));
            Ok(2)
        }
    }
}

/// One `poly fmt` or `poly check` invocation, after parsing.
struct Invocation<'a> {
    paths: Vec<PathBuf>,
    flags: Vec<&'a str>,
    /// `None` leaves the decision to poly.toml; the flag beats the file.
    fail_on: Option<FailOn>,
    format: Format,
}

impl Invocation<'_> {
    fn has(&self, flag: &str) -> bool {
        self.flags.contains(&flag)
    }

    /// `--no-ignore` and `--hidden` are spelled the way ripgrep and fd spell
    /// them, and mean the same things here: walk the files git was told to
    /// leave alone, and walk the dotted ones.
    fn walk(&self) -> Walk {
        Walk {
            ignores: if self.has("--no-ignore") {
                Ignores::Disregard
            } else {
                Ignores::Respect
            },
            hidden: if self.has("--hidden") {
                Hidden::Include
            } else {
                Hidden::Skip
            },
        }
    }
}

/// Split `rest` into paths and the flags `cmd` actually reads.
///
/// `--check` only means anything to `fmt`, which used to accept it for `check`
/// too and ignore it. `poly check --check .` then looked like a dry run, did
/// the real thing, and exited 0 -- a flag that is spelled right and silently
/// does nothing is worse than one that is rejected.
fn split_flags<'a>(cmd: &str, rest: &'a [String]) -> Result<Invocation<'a>> {
    let mut paths = Vec::new();
    let mut flags = Vec::new();
    let mut fail_on = None;
    let mut format = Format::default();
    // Which flag ate the previous argument, so the error names the one the
    // user typed rather than whichever check happens to run first.
    let mut expecting: Option<&str> = None;
    for arg in rest {
        // `--fail-on error` and `--fail-on=error` both work; the separated
        // form is what people type, the joined form is what scripts generate.
        match expecting.take() {
            Some("--fail-on") => {
                fail_on = Some(FailOn::parse(arg).map_err(|e| anyhow::anyhow!(e))?);
                continue;
            }
            Some("--format") => {
                format = Format::parse(arg)?;
                continue;
            }
            Some(other) => unreachable!("{other} takes no value"),
            None => {}
        }
        let Some(flag) = arg.strip_prefix("--").map(|_| arg.as_str()) else {
            paths.push(PathBuf::from(arg));
            continue;
        };
        // Before the `--flag=value` forms below, which would otherwise consume
        // these two without ever reaching the match.
        if cmd == "minify" && (flag.starts_with("--fail-on") || flag.starts_with("--format")) {
            bail!("{flag} does not apply to `poly minify`");
        }
        if let Some(value) = flag.strip_prefix("--fail-on=") {
            fail_on = Some(FailOn::parse(value).map_err(|e| anyhow::anyhow!(e))?);
            continue;
        }
        if let Some(value) = flag.strip_prefix("--format=") {
            format = Format::parse(value)?;
            continue;
        }
        match flag {
            // minify produces no findings to shape and runs entirely on
            // embedded engines, so there is nothing for these to act on. Same
            // reasoning as the `--compact` check below: a flag spelled right
            // that silently does nothing is worse than one that is rejected.
            "--fail-on" | "--format" | "--strict" | "--compact" if cmd == "minify" => {
                bail!("{flag} does not apply to `poly minify`")
            }
            "--fail-on" | "--format" => expecting = Some(flag),
            "--strict" | "--changed" | "--compact" | "--no-ignore" | "--hidden" => flags.push(flag),
            "--check" if cmd == "fmt" => flags.push(flag),
            "--check" => bail!(
                "--check is a `poly fmt` flag: `poly check` never writes, so it is \
                 always a dry run"
            ),
            other => bail!("unknown flag: {other}"),
        }
    }
    match expecting {
        Some("--fail-on") => {
            bail!("--fail-on needs a severity: error, warning, info, hint or never")
        }
        Some("--format") => bail!("--format needs a shape: text, json, table or table_markdown"),
        _ => {}
    }
    // Same reasoning as `poly check --check`: a flag that is spelled right and
    // silently does nothing is worse than one that is rejected. --compact
    // trims the text record; the other shapes have no record to trim.
    if flags.contains(&"--compact") && format != Format::Text {
        bail!("--compact shapes `--format text`: the other shapes carry every field already");
    }
    if paths.is_empty() {
        paths.push(PathBuf::from("."));
    }
    Ok(Invocation {
        paths,
        flags,
        fail_on,
        format,
    })
}

/// 4C machines keep one core for the editor (02 §3.5).
fn init_thread_pool() {
    let threads =
        std::thread::available_parallelism().map_or(1, |n| n.get().saturating_sub(1).max(1));
    let _ = rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .stack_size(STACK)
        .build_global();
}

/// `--changed`: swap the walk roots for the git-changed file list.
fn changed_scope(paths: &[PathBuf]) -> Result<Option<Vec<PathBuf>>> {
    let root = crate::batch::git_root(paths.first().unwrap())
        .context("--changed requires a git repository")?;
    let files = crate::batch::git_changed_files(&root)?;
    if files.is_empty() {
        eprintln!("no changed files");
        return Ok(None);
    }
    Ok(Some(files))
}

/// A file `--check` found unformatted, as an issue.
///
/// Not an editorialization: it is the same claim `poly check` makes about a
/// lint violation — this file, this position, this is wrong, here is the
/// remedy — and CI has no reason to parse it differently just because a
/// formatter rather than a linter found it. Line 1 column 1 because a diff has
/// no single position; the fix line names the command that resolves it.
fn unformatted(file: PathBuf) -> FileIssue {
    FileIssue {
        file,
        issue: poly_core::diag::Issue {
            line: 0,
            col: 0,
            end_line: 0,
            end_col: 0,
            severity: report::UNFORMATTED,
            code: "unformatted".to_string(),
            message: "file is not formatted".to_string(),
            source: "poly",
            fix: Some(Fix::Reformat),
            url: None,
        },
    }
}

/// A file the formatter could not process. Placed where the parser stopped
/// when it said, line 1 otherwise (a missing tool, a rejected option) — the
/// message carries the rest either way.
fn format_failure(file: PathBuf, error: &str) -> FileIssue {
    let (line, col) = poly_core::diag::parse_position(error).unwrap_or((1, 1));
    FileIssue {
        file,
        issue: poly_core::diag::Issue {
            line: line - 1,
            col: col - 1,
            end_line: line - 1,
            end_col: col,
            severity: Severity::Error,
            code: "format".to_string(),
            message: error.to_string(),
            source: "poly",
            fix: None,
            url: None,
        },
    }
}

fn cmd_fmt(inv: &Invocation) -> Result<i32> {
    init_thread_pool();
    let (check, strict, compact) = (
        inv.has("--check"),
        inv.has("--strict"),
        inv.has("--compact"),
    );
    let config = poly_core::Config::discover(&inv.paths[0])?;
    settings::enforce(&config)?;
    // The flag beats poly.toml: a policy belongs in the file so the editor and
    // CI share it, but one run wanting a different answer is why flags exist.
    let fail_on = inv.fail_on.unwrap_or(config.format_fail_on);
    let paths: Vec<PathBuf> = if inv.has("--changed") {
        match changed_scope(&inv.paths)? {
            Some(files) => files,
            None => return Ok(0),
        }
    } else {
        inv.paths.clone()
    };
    let tally = crate::batch::format_paths(&paths, check, inv.walk())?;

    let base = std::env::current_dir().and_then(|d| d.canonicalize()).ok();
    let shown = |path: &Path| match &base {
        Some(base) => relative_to_base(path, base),
        None => path.to_path_buf(),
    };
    // Under --check an unformatted file is a finding; otherwise it was fixed,
    // which is a log line rather than something to report.
    let mut issues: Vec<FileIssue> = if check {
        tally
            .changed
            .iter()
            .map(|p| unformatted(shown(p)))
            .collect()
    } else {
        Vec::new()
    };
    issues.extend(
        tally
            .errors
            .iter()
            .map(|(path, err)| format_failure(shown(path), err)),
    );
    let formatted: Vec<String> = if check {
        Vec::new()
    } else {
        tally
            .changed
            .iter()
            .map(|p| shown(p).display().to_string())
            .collect()
    };
    let missing = crate::fmt::missing_formatters();
    print!(
        "{}",
        report::Fmt {
            issues: &issues,
            formatted: &formatted,
            fail_on,
            total: tally.total,
            unchanged: tally.unchanged,
            missing: &missing,
            check,
        }
        .render(inv.format, compact)
    );
    eprintln!(
        "{} files: {} {}, {} unchanged, {} errors{}",
        tally.total,
        tally.changed.len(),
        if check {
            "need formatting"
        } else {
            "formatted"
        },
        tally.unchanged,
        tally.errors.len(),
        if missing.is_empty() {
            String::new()
        } else {
            format!(
                ", {} formatters missing ({})",
                missing.len(),
                missing.join(", ")
            )
        }
    );
    // Same rule as `check --strict`: an absent tool is a skipped file, and a
    // skipped file is the CI/editor split poly exists to close.
    if !tally.errors.is_empty() || (strict && !missing.is_empty()) {
        return Ok(2);
    }
    // An unformatted file is a warning, so fail-on decides whether it is
    // fatal. The files are still listed either way: the report is useful even
    // when the pipeline is gated on something stricter.
    let fatal = check && !tally.changed.is_empty() && fail_on.fails(report::UNFORMATTED);
    Ok(if fatal { 1 } else { 0 })
}

/// `poly minify <paths>`: strip a file down to what a machine needs.
///
/// JSON, CSS, HTML, XML, JavaScript and TypeScript; every other language in the
/// walk is skipped rather than refused, because a caller who points this at a
/// directory hands over every file in it. `minifiable_language` is where the
/// list is decided and why.
///
/// Its own command rather than a `poly fmt` flag because the two have opposite
/// contracts -- `fmt` makes a file match the project's style, and nobody's
/// style is one 40KB line. Sharing the walk with `fmt` is what makes it worth
/// having in the CLI at all: the same paths, the same excludes, the same
/// answer as the editor command (R5/A4).
fn cmd_minify(inv: &Invocation) -> Result<i32> {
    init_thread_pool();
    let paths: Vec<PathBuf> = if inv.has("--changed") {
        match changed_scope(&inv.paths)? {
            Some(files) => files,
            None => return Ok(0),
        }
    } else {
        inv.paths.clone()
    };
    let tally = crate::batch::minify_paths(&paths, inv.walk())?;

    let base = std::env::current_dir().and_then(|d| d.canonicalize()).ok();
    let shown = |path: &Path| match &base {
        Some(base) => relative_to_base(path, base),
        None => path.to_path_buf(),
    };
    for path in &tally.changed {
        println!("minified {}", shown(path).display());
    }
    for (path, err) in &tally.errors {
        eprintln!("{}: {err}", shown(path).display());
    }
    eprintln!(
        "{} files: {} minified, {} unchanged, {} errors",
        tally.total,
        tally.changed.len(),
        tally.unchanged,
        tally.errors.len()
    );
    // A file that could not be parsed is the only failure here; "already
    // minified" is a normal outcome, not a finding.
    Ok(if tally.errors.is_empty() { 0 } else { 2 })
}

/// One path shape for every tool, anchored at `base`.
///
/// Each linter reports paths its own way — ruff absolutizes, shellcheck echoes
/// back the `./x` it was handed, and the embedded engines report the bare
/// relative path the walk found — so a single run printed three different
/// shapes for files sitting in the same directory, and anything parsing the
/// output (CI annotations, editor terminal links) had to cope with all of them.
/// Applied before the sort, so issues for one file also stay together instead
/// of splitting by whichever tool found them.
///
/// `base` is the caller's canonicalized cwd: on macOS that reads as /tmp while
/// ruff reports /private/tmp, and comparing the two unresolved would match
/// nothing. Anything that fails to resolve (a stdin buffer, a file deleted
/// mid-run) keeps the form the tool gave, which still beats an empty path.
fn relative_to_base(file: &Path, base: &Path) -> PathBuf {
    match resolve_report(file, base) {
        Some(abs) => abs
            .strip_prefix(base)
            .map_or(abs.clone(), Path::to_path_buf),
        None => file.strip_prefix("./").unwrap_or(file).to_path_buf(),
    }
}

/// The file a tool's report names, as an absolute path — the shape
/// `poly.toml` lookups and its patterns are both anchored against.
///
/// A relative report is resolved against `base`, not the process cwd. The two
/// are the same directory in production; saying so explicitly is what keeps
/// this a pure function instead of one reading ambient state. `None` when the
/// path does not resolve (a stdin buffer, a file deleted mid-run).
fn resolve_report(file: &Path, base: &Path) -> Option<PathBuf> {
    let stripped = file.strip_prefix("./").unwrap_or(file);
    let absolute = if stripped.is_absolute() {
        stripped.to_path_buf()
    } else {
        base.join(stripped)
    };
    absolute.canonicalize().ok()
}

/// shellcheck over the shell embedded in one file, reported on that file.
///
/// The two halves of the seam meet here and nowhere else: poly-engines knows
/// which text is shell and where it came from, poly-tools knows how to run
/// shellcheck, and neither can see the other. `relocate` is what makes the
/// findings about the Dockerfile or the workflow rather than about a snippet
/// nobody can open — everything else on the issue is shellcheck's own answer,
/// under shellcheck's own name and code, because it is.
///
/// Shared by `poly check` and the daemon so a squiggle in the editor and a
/// `file:line:col` in CI cannot disagree (R5/A4).
///
/// One shellcheck process per snippet, and they run in parallel because there
/// are as many of them as the file has `run:` blocks: shellcheck is a Haskell
/// binary that costs ~17ms to start, so this repo's own `ci.yml` with 28 of
/// them took half a second in a straight loop and 130ms here. actionlint pays
/// the same per-script cost and hides it the same way. `collect` into a
/// `Result` keeps the order the snippets were extracted in, so the report does
/// not shuffle between runs.
fn embedded_shell(
    shellcheck: &Path,
    snippets: &[poly_engines::shell::Snippet],
    text: &str,
) -> Result<Vec<poly_core::diag::Issue>> {
    let found: Vec<Vec<poly_core::diag::Issue>> = snippets
        .par_iter()
        .map(|snippet| {
            let reported = poly_tools::run::shellcheck_script(
                shellcheck,
                snippet.script(),
                snippet.shell(),
                snippet.excluded(),
            )?;
            Ok(reported
                .into_iter()
                .map(|mut issue| {
                    snippet.relocate(text, &mut issue);
                    issue
                })
                .collect())
        })
        .collect::<Result<_>>()?;
    Ok(found.into_iter().flatten().collect())
}

/// Will this run report nothing from hadolint?
///
/// Gates the one thing poly says about hadolint's own `# hadolint ignore=`
/// comments, so it has to mean "off", not "absent". A project that asked for
/// hadolint and does not have it is already told so by name -- nagging it about
/// suppression syntax on top would be poly answering a question nobody asked.
///
/// Resolved offline: this decides what to *say*, and a sentence about a comment
/// is not a reason to fetch a linter.
fn hadolint_is_off(config: &poly_core::Config) -> bool {
    matches!(
        poly_tools::resolve("hadolint", config, true),
        poly_tools::Resolved::Disabled | poly_tools::Resolved::OffByDefault
    )
}

/// The coverage verdict a resolution alone decides, or `None` when the tool is
/// there and what happens next is the run's answer.
fn resolution_status(resolved: &poly_tools::Resolved) -> Option<coverage::Status> {
    match resolved {
        poly_tools::Resolved::Managed(_)
        | poly_tools::Resolved::Path(_)
        | poly_tools::Resolved::Pinned(_) => None,
        poly_tools::Resolved::Disabled => Some(coverage::Status::Disabled),
        poly_tools::Resolved::OffByDefault => Some(coverage::Status::OffByDefault),
        poly_tools::Resolved::Missing(reason) => Some(coverage::Status::Missing(reason.clone())),
    }
}

/// A linter that ran and broke, said twice on purpose: here when it happens,
/// and again in the coverage block at the end.
///
/// A golangci-lint that dies thirty seconds into a two-minute run is progress
/// information, and the block cannot print until every other tool has finished.
/// Both sentences are produced here so the two cannot word it differently.
fn failure(tool: &str, err: &anyhow::Error) -> coverage::Status {
    let why = format!("{err:#}");
    eprintln!("{tool}: failed — {why}");
    coverage::Status::Failed(why)
}

/// What poly says about a project-local linter this project does not carry.
///
/// Not a gap and not something to fix: eslint checks the files of projects that
/// chose eslint, and poly downloading one would be poly formatting a repository
/// with a tool its CI never runs (A3). It is still a row, because "nothing
/// linted these 200 TypeScript files" is exactly the answer somebody reading a
/// green run came for. The wording restates `project::eslint`'s own rule --
/// binary plus config -- since that is what a reader has to satisfy.
const NO_BIOME: &str = "no node_modules/.bin/biome with a biome.json above these files";
const NO_ESLINT: &str = "no node_modules/.bin/eslint with an eslint config above these files";

/// The embedded linter poly will actually run on this file.
///
/// `poly_engines::lint::engine` says which embedded checker *exists* for a
/// file; for JavaScript and TypeScript that is a different question from
/// whether poly runs it. A project carrying eslint or biome has chosen a
/// linter, its CI runs that one, and poly reporting deno_lint's findings beside
/// it would be the hadolint double-report again -- two codes and two levels for
/// one defect, with `--fail-on` deciding by whoever spoke first (A3, 09 §4.2).
/// Every other language has no project-local linter to hand off to, so there
/// the two answers are the same.
///
/// One function rather than a check beside each caller, because the three
/// callers are the two halves of `poly check` -- what gets read, and what the
/// coverage block claims was read -- and the daemon, which has to agree with
/// both or the editor squiggles a rule CI never reports (A4).
pub fn lint_engine(lang: &str, path: &Path) -> Option<&'static str> {
    let engine = poly_engines::lint::engine(lang, path)?;
    if engine == "deno_lint" && project_js_linter(path) {
        return None;
    }
    Some(engine)
}

/// Does this project carry its own JavaScript linter above `path`?
///
/// The same detection `poly check` and the daemon already use to run them:
/// binary plus config, nearest first. A biome.json counts because biome lints
/// as well as formats -- `poly fmt` defers to it for the same reason.
fn project_js_linter(path: &Path) -> bool {
    crate::fmt::cached_project_tool("eslint", path).is_some()
        || crate::fmt::cached_project_tool("biome", path).is_some()
}

fn cmd_check(inv: &Invocation) -> Result<i32> {
    let (strict, compact) = (inv.has("--strict"), inv.has("--compact"));
    let paths = &inv.paths;
    // Tool binaries resolve against the top-level config: one run invokes each
    // linter once over a batch, so there is no per-file choice to make.
    // Language mapping and excludes are per file (batch::resolve_targets).
    let config = poly_core::Config::discover(paths.first().unwrap())?;
    settings::enforce(&config)?;
    let fail_on = inv.fail_on.unwrap_or(config.lint_fail_on);
    let scope: Vec<PathBuf> = if inv.has("--changed") {
        match changed_scope(paths)? {
            Some(files) => files,
            None => return Ok(0),
        }
    } else {
        paths.clone()
    };
    // Every file the walk kept, and then the subset poly can name a language
    // for. Spelling wants the first list -- a LICENSE is worth reading and has
    // no language -- and every other linter wants the second. A diagram's save
    // file is in neither (poly_core::diagram_file), named on the command line
    // or not: a pre-commit hook names every staged file.
    let walked: Vec<_> = crate::batch::resolve_files(&scope, Scope::Lint, inv.walk())?
        .into_iter()
        .filter(|(path, config)| config.language(path).is_some() || !poly_core::diagram_file(path))
        .collect();
    let files: Vec<(PathBuf, String, Arc<poly_core::Config>)> = walked
        .iter()
        .filter_map(|(path, config)| {
            Some((path.clone(), config.language(path)?, Arc::clone(config)))
        })
        .collect();

    // (tool, files-it-lints) groups.
    let group = |lang: &str| -> Vec<PathBuf> {
        files
            .iter()
            .filter(|(_, l, _)| l == lang)
            .map(|(p, _, _)| p.clone())
            .collect()
    };
    // Every file that carries shell without being shell: a Dockerfile `RUN`, a
    // workflow `run:`. Counted before anything is resolved, because it decides
    // whether shellcheck is worth fetching at all -- and, when it is not there,
    // it is the size of the hole nobody used to be told about.
    let shell_hosts = files
        .iter()
        .filter(|(path, lang, _)| poly_engines::shell::hosts_shell(lang, path))
        .count();
    let shell_scripts = group("shellscript");
    // Resolved once for the whole run and shared by both consumers -- the `.sh`
    // job and the shell embedded in those hosts. They are one answer about one
    // binary, and resolving separately made the coverage report depend on which
    // consumer asked first. `None` when the run has no shell of either kind, so
    // a repository with neither still never pays for a download it cannot use.
    let shellcheck: Option<poly_tools::Resolved> = (!shell_scripts.is_empty() || shell_hosts > 0)
        .then(|| poly_tools::resolve("shellcheck", &config, false));

    type Runner<'a> = Box<dyn Fn(&Path, &[PathBuf]) -> Result<Vec<FileIssue>> + 'a>;
    let jobs: Vec<(&str, Vec<PathBuf>, Runner)> = vec![
        (
            "shellcheck",
            shell_scripts.clone(),
            Box::new(poly_tools::run::shellcheck_files),
        ),
        (
            "hadolint",
            group("dockerfile"),
            Box::new(poly_tools::run::hadolint_files),
        ),
        (
            "actionlint",
            files
                .iter()
                .map(|(p, _, _)| p)
                .filter(|p| poly_core::is_workflow_file(p))
                .cloned()
                .collect(),
            Box::new(poly_tools::run::actionlint_files),
        ),
        (
            "tflint",
            group("terraform"),
            Box::new(poly_tools::run::tflint_files),
        ),
        (
            "golangci-lint",
            group("go"),
            Box::new(poly_tools::run::golangci_files),
        ),
        (
            "cargo",
            group("rust"),
            Box::new(poly_tools::run::clippy_files),
        ),
        (
            "swiftlint",
            group("swift"),
            Box::new(poly_tools::run::swiftlint_files),
        ),
        ("arity", group("r"), Box::new(poly_tools::run::arity_files)),
    ];

    let mut issues: Vec<FileIssue> = Vec::new();
    // Which checker looked at what, and why the ones that did not, did not. It
    // is also this run's bookkeeping: a linter that malfunctions (bad config,
    // concurrent run, unbuildable module) must not abort the command and throw
    // away every other tool's findings, so it is recorded here and still exits
    // 2 at the end -- "could not check" is not "clean".
    let mut coverage = coverage::Coverage::default();

    // Embedded engines (sqruff, selene, ruff, typos) linted only inside the
    // daemon, so `poly check` stayed silent on exactly the files the editor was
    // flagging. R5/A4 wants one answer, not two.
    //
    // Spelling runs over every walked file and the language-keyed linters over
    // the ones that have a language, in one pass, because the alternative is
    // two rayon passes over the same tree reading many of the same files twice.
    // Shell lives inside files that are not shell scripts -- a Dockerfile `RUN`
    // and a workflow `run:` -- and until now nobody checked it: poly's own rules
    // for both stop at the shell, and hadolint's and actionlint's SC findings
    // arrive under their name and at their position, which is the `RUN` or the
    // `run:` key rather than the offending word. poly-engines lifts the script
    // out and holds the map back; resolving and spawning shellcheck cannot live
    // there, so it happens here, exactly as actionlint is already handed the
    // shellcheck poly resolved.
    //
    // The binary comes from the run-wide resolution above; `None` here means
    // shellcheck is missing or off, and the coverage row says which. Silence was
    // the old answer, and on Windows -- where shellcheck has no build at all --
    // it meant every `RUN` and every `run:` in the repository went unchecked
    // without one word about it.
    let embedded_shellcheck: Option<PathBuf> = shellcheck
        .as_ref()
        .and_then(poly_tools::Resolved::command)
        .map(Path::to_path_buf);
    if let Some(resolved) = &shellcheck {
        // Recorded before the run, from the resolution, so the row exists even
        // when the only shell in the repository is embedded and the `.sh` job
        // below never runs. The job overwrites it if the run itself fails.
        coverage.record(
            "shellcheck",
            shell_scripts.len() + shell_hosts,
            resolution_status(resolved).unwrap_or(coverage::Status::Ran),
        );
    }

    if !walked.is_empty() {
        init_thread_pool();
        // Each file's findings, whether a JSON Schema checked it, and whether
        // it is a spec whose references were followed. Which files a schema
        // reaches is only known once a file is read -- the directive is a line
        // in it -- and a spec is told from any other JSON or YAML by a key in
        // it, so unlike the engine rows below, those two rows are counted here
        // rather than derived.
        let results: Vec<Result<(Vec<FileIssue>, bool, bool)>> = walked
            .par_iter()
            .map(|(path, config)| {
                let mut found = poly_engines::lint::spell(path)?;
                found.extend(poly_engines::lint::unicode(path)?);
                let mut schema_checked = false;
                let mut spec_checked = false;
                if let Some(lang) = config.language(path) {
                    let linted = lint_engine(&lang, path).is_some();
                    let embeds = embedded_shellcheck.is_some()
                        && poly_engines::shell::hosts_shell(&lang, path);
                    let schema = poly_engines::schema::applies(&lang);
                    let refs = poly_engines::json_ref::applies(&lang);
                    if linted || embeds || schema || refs {
                        let text = std::fs::read_to_string(path)
                            .with_context(|| format!("reading {}", path.display()))?;
                        if linted {
                            found.extend(poly_engines::lint::lint(&lang, path, &text)?);
                        }
                        if embeds {
                            let snippets = poly_engines::shell::embedded(&lang, path, &text);
                            found.extend(embedded_shell(
                                embedded_shellcheck.as_deref().expect("checked above"),
                                &snippets,
                                &text,
                            )?);
                        }
                        if schema {
                            if let Some(more) = poly_engines::schema::lint(
                                &lang,
                                path,
                                &text,
                                &config.lint_schemas(path),
                                poly_tools::schema,
                            )? {
                                found.extend(more);
                                schema_checked = true;
                            }
                        }
                        if refs {
                            if let Some(more) = poly_engines::json_ref::lint(&lang, path, &text) {
                                found.extend(more);
                                spec_checked = true;
                            }
                        }
                    }
                }
                let found = found
                    .into_iter()
                    .map(|issue| FileIssue {
                        file: path.clone(),
                        issue,
                    })
                    .collect();
                Ok((found, schema_checked, spec_checked))
            })
            .collect();
        let mut broken = 0usize;
        // One broken config is one message. Every file under an unparsable
        // _typos.toml or ruff.toml fails with the same sentence, and a repo of
        // any size would bury every other finding under thousands of copies of
        // it -- which the repo-wide typos subprocess never did, because it read
        // the config once.
        let mut said: std::collections::HashSet<String> = std::collections::HashSet::new();
        // The one the coverage row carries. First rather than any, because the
        // walk is ordered and a row that reads differently between two runs
        // over the same tree is a row nobody can diff.
        let mut first_failure: Option<String> = None;
        let mut schema_files = 0usize;
        let mut spec_files = 0usize;
        for result in results {
            match result {
                Ok((found, schema_checked, spec_checked)) => {
                    issues.extend(found);
                    schema_files += usize::from(schema_checked);
                    spec_files += usize::from(spec_checked);
                }
                Err(err) => {
                    broken += 1;
                    let message = format!("{err:#}");
                    if said.insert(message.clone()) {
                        eprintln!("embedded lint: failed — {message}");
                    }
                    first_failure.get_or_insert(message);
                }
            }
        }

        // Which embedded checker had which files, from `lint_engine` -- the
        // same pairing the pass above used to decide what to read. Derived
        // rather than counted inside the parallel loop, and derived from that
        // function rather than from a list beside it, because a coverage report
        // claiming a checker ran over files it never saw is worse than no
        // report at all.
        let mut engines: std::collections::BTreeMap<&'static str, usize> = Default::default();
        for (path, lang, _) in &files {
            if let Some(engine) = lint_engine(lang, path) {
                *engines.entry(engine).or_default() += 1;
            }
        }
        for (engine, scope) in engines {
            coverage.record(engine, scope, coverage::Status::Ran);
        }
        // Spelling is the one checker with no language: it reads a LICENSE and
        // a .mailmap as readily as a .rs, so its scope is every file the walk
        // kept (`spell`).
        coverage.record("typos", walked.len(), coverage::Status::Ran);
        // Only when a file named a schema: a row reading "schema 0 files" in
        // every repository without one would be a line about nothing.
        if schema_files > 0 {
            coverage.record("schema", schema_files, coverage::Status::Ran);
        }
        // The same for specs, and named as the engines poly wrote are: the row
        // is the prefix of the code its findings carry.
        if spec_files > 0 {
            coverage.record("poly/openapi", spec_files, coverage::Status::Ran);
        }
        // Not attributed to an engine: the failure is a file poly could not
        // read or a configuration none of them could load, and blaming ruff for
        // an unreadable _typos.toml would be a worse answer than naming the
        // pass. The engine rows above stand -- they did run, over the rest.
        if let Some(why) = first_failure {
            coverage.record("embedded lint", broken, coverage::Status::Failed(why));
        }
    }

    // biome and eslint are project-local only: silence is correct for projects
    // without them, and a project may well run both (biome to format, eslint
    // for rules biome has no equivalent of), so neither excludes the other.
    let biome_targets: Vec<PathBuf> = poly_tools::project::BIOME_LANGUAGES
        .iter()
        .flat_map(|l| group(l))
        .collect();
    if let Some(first) = biome_targets.first() {
        match poly_tools::project::biome(first) {
            Some(bin) => {
                let root = poly_tools::project::root_of(&bin)
                    .unwrap_or(Path::new("."))
                    .to_path_buf();
                coverage.record(
                    "biome",
                    biome_targets.len(),
                    match poly_tools::run::biome_files(&bin, &root, &biome_targets) {
                        Ok(found) => {
                            issues.extend(found);
                            coverage::Status::Ran
                        }
                        Err(err) => failure("biome", &err),
                    },
                );
            }
            None => coverage.record(
                "biome",
                biome_targets.len(),
                coverage::Status::Absent(NO_BIOME),
            ),
        }
    }
    let ts_files = group("typescript");
    if let Some(first) = ts_files.first() {
        match poly_tools::project::eslint(first) {
            Some(eslint) => coverage.record(
                "eslint",
                ts_files.len(),
                match poly_tools::run::eslint_files(&eslint, &ts_files) {
                    Ok(found) => {
                        issues.extend(found);
                        coverage::Status::Ran
                    }
                    Err(err) => failure("eslint", &err),
                },
            ),
            None => coverage.record(
                "eslint",
                ts_files.len(),
                coverage::Status::Absent(NO_ESLINT),
            ),
        }
    }
    for (name, targets, runner) in jobs {
        if targets.is_empty() {
            continue;
        }
        // shellcheck is resolved once for the whole run, above, because three
        // consumers share the answer; every other tool is resolved here, when
        // its own files turn out to exist.
        let own;
        let resolved = match (name, shellcheck.as_ref()) {
            ("shellcheck", Some(hoisted)) => hoisted,
            _ => {
                own = poly_tools::resolve(name, &config, false);
                &own
            }
        };
        // The embedded snippets are shellcheck's too, so its row counts them;
        // see the pre-run record above, which this one supersedes.
        let scope = targets.len() + if name == "shellcheck" { shell_hosts } else { 0 };
        let status = match resolution_status(resolved) {
            Some(status) => status,
            None => {
                let cmd = resolved
                    .command()
                    .expect("resolution_status said it resolved");
                match runner(cmd, &targets) {
                    Ok(found) => {
                        issues.extend(found);
                        coverage::Status::Ran
                    }
                    Err(err) => failure(name, &err),
                }
            }
        };
        coverage.record(name, scope, status);
    }

    // Both steps need the same thing — the absolute path behind whatever shape
    // the tool printed — so both live here. A cwd that cannot be read means a
    // relative report resolves to nothing, and the findings are reported as the
    // tool worded them rather than being silently dropped.
    if let Ok(base) = std::env::current_dir().and_then(|d| d.canonicalize()) {
        // The config governing each *file*, not the top-level one: a package's
        // poly.toml has to silence its own rules in `poly check` exactly as it
        // does in the editor, or the suppression is one more thing that only
        // works on one side (A4).
        let mut configs = poly_core::ConfigCache::new();
        let mut inline = poly_core::InlineCache::new();
        // A `# poly: ignore` comment poly cannot read is a finding of its own,
        // and it has to come from the file rather than from a finding: a
        // comment in a file nothing else reported on is exactly the one nobody
        // would otherwise notice silencing nothing. Every walked file, so the
        // set is the one `[lint] exclude` already narrowed.
        let hadolint_off = hadolint_is_off(&config);
        for (path, config) in &walked {
            let Some(path) = resolve_report(path, &base) else {
                continue;
            };
            for issue in inline.for_file(&path, config).syntax_issues(hadolint_off) {
                issues.push(FileIssue {
                    file: path.clone(),
                    issue,
                });
            }
        }
        issues.retain(|found| match resolve_report(&found.file, &base) {
            Some(path) => {
                let config = configs.for_file(&path);
                !config.lint_ignored(&path, found.issue.source, &found.issue.code)
                    && !inline.for_file(&path, &config).suppresses(
                        found.issue.line,
                        found.issue.source,
                        &found.issue.code,
                    )
            }
            None => true,
        });
        // Before the paths are made relative, because the level a rule is
        // reported at is a decision of the poly.toml above *that* file, and
        // before the report is built, so the word printed, the exit code and
        // the `fatal` field cannot disagree about it.
        for found in &mut issues {
            let Some(path) = resolve_report(&found.file, &base) else {
                continue;
            };
            if let Some(severity) = configs
                .for_file(&path)
                .lint_severity(found.issue.source, &found.issue.code)
            {
                found.issue.severity = severity;
            }
        }
        for issue in &mut issues {
            issue.file = relative_to_base(&issue.file, &base);
        }
    }
    issues.sort_by(|a, b| {
        (&a.file, a.issue.line, a.issue.col).cmp(&(&b.file, b.issue.line, b.issue.col))
    });
    let report = report::Check {
        issues: &issues,
        fail_on,
        coverage: &coverage,
    };
    print!("{}", report.render(inv.format, compact));
    // Above the summary line and below the report: a reader who wants to know
    // whether a green run means anything reads it in the order they ask --
    // findings, then who looked.
    eprint!("{}", coverage.render());
    // Every issue is still printed; fail-on only decides the exit code. The
    // count of what is below the line is spelled out so a green run with
    // visible findings does not read as a bug.
    let fatal = report.fatal();
    eprintln!(
        "{} tools ran, {} issues{}",
        coverage.ran(),
        issues.len(),
        if fatal == issues.len() {
            String::new()
        } else {
            format!(" ({} below fail-on)", issues.len() - fatal)
        },
    );
    // A tool that broke means this run cannot say the tree is clean. `--strict`
    // extends that to a tool poly could not find at all -- an absent tool is a
    // skipped file, and a skipped file is the CI/editor split poly exists to
    // close. Neither covers a tool that is off or one this project does not
    // carry: those are decisions somebody made, not gaps.
    if coverage.failed() > 0 || (strict && coverage.missing() > 0) {
        return Ok(2);
    }
    Ok(if fatal == 0 { 0 } else { 1 })
}

/// Where a whole-program analysis of `from` has to start.
///
/// A `go.work` anywhere above beats the module it contains, and that is the
/// entire cross-module story: the workspace file is what puts several modules
/// into one build list, so a function called only from a sibling module is
/// reachable when the analysis starts there and dead when it starts one level
/// down. Tooltitude reaches the same answer with an index of its own; this
/// reaches it with the mechanism the Go team shipped for it.
///
/// Without a go.work the module is the whole program, which is the truth for a
/// single-module repository and an over-report for a library — see the caller.
fn go_analysis_root(from: &Path) -> Option<PathBuf> {
    let mut here = Some(from);
    let mut module = None;
    while let Some(dir) = here {
        if dir.join("go.work").is_file() {
            return Some(dir.to_path_buf());
        }
        // Kept rather than returned: a go.work further up is still the better
        // answer, and this is only what to fall back to.
        if module.is_none() && dir.join("go.mod").is_file() {
            module = Some(dir.to_path_buf());
        }
        here = dir.parent();
    }
    module
}

/// The project a JS/TS analysis would run over: whichever directory holds the
/// knip that will answer.
///
/// The tool's own location is the root because that is how npm projects are
/// laid out -- `node_modules/.bin` sits next to the package.json declaring the
/// entry points knip starts from. A nearer package.json in a monorepo package
/// has neither.
fn js_analysis_root(from: &Path) -> Option<PathBuf> {
    poly_tools::project::knip(from)
        .and_then(|bin| poly_tools::project::root_of(&bin).map(Path::to_path_buf))
}

/// The project a Python analysis would run over.
///
/// A marker file and not "the directory has .py in it": vulture takes any path
/// and will happily report on a lone script, but `poly deadcode .` in a
/// repository with no Python must find nothing to do rather than walk it.
fn python_analysis_root(from: &Path) -> Option<PathBuf> {
    const MARKERS: &[&str] = &["pyproject.toml", "setup.py", "setup.cfg"];
    let mut here = Some(from);
    while let Some(dir) = here {
        if MARKERS.iter().any(|name| dir.join(name).is_file()) {
            return Some(dir.to_path_buf());
        }
        here = dir.parent();
    }
    None
}

/// The project's own .py files, as `poly check` would find them.
///
/// The same walk and the same excludes, so "which files are this project's"
/// has one answer. vulture has no notion of a virtualenv and would otherwise
/// report on every module under `venv/`.
fn python_sources(root: &Path) -> Result<Vec<PathBuf>> {
    let walk = Walk {
        ignores: Ignores::Respect,
        hidden: Hidden::Skip,
    };
    Ok(
        batch::resolve_targets(&[root.to_path_buf()], Scope::Lint, walk, |_| true)?
            .into_iter()
            .filter(|(_, language, _)| language == "python")
            .map(|(path, _, _)| path)
            .collect(),
    )
}

/// `poly config export`: the annotated default poly.toml, on stdout.
///
/// Generated rather than kept as a file in the repo because the parts that
/// drift are exactly the parts poly already knows -- a pinned version, a tool
/// that became a library, the release number in "as of poly 0.1.0". Redirecting
/// this into poly.toml is a no-op by construction; `--self-test` is the gate's
/// non-vacuity check, since diffing the binary's output against a file the
/// binary wrote would otherwise pass forever on a generator that stopped
/// generating.
fn cmd_config(rest: &[String]) -> Result<i32> {
    match rest.first().map(String::as_str) {
        Some("export") => {
            if rest.iter().any(|a| a == "--self-test") {
                settings::self_test()?;
            } else {
                print!("{}", settings::export());
            }
            Ok(0)
        }
        other => bail!("usage: poly config export [--self-test] (got {other:?})"),
    }
}

/// The whole-program analysis tools `poly deadcode` dispatches to, and what to
/// say when one is not installed.
///
/// Every one comes from the language's own toolchain, so the instruction is
/// that toolchain's rather than a poly download. A table rather than three
/// literals inside `dead_code_jobs` because `[tools]` accepts these names too
/// (see `dead_code_tool`), and `settings` has to document and recognise exactly
/// the names that work.
pub(crate) const ANALYSIS_TOOLS: &[(&str, &str)] = &[
    (
        "deadcode",
        "It ships with the Go toolchain's own tools:\n  \
         go install golang.org/x/tools/cmd/deadcode@latest",
    ),
    (
        "knip",
        "It is a project dependency:\n  npm install --save-dev knip",
    ),
    (
        "vulture",
        "Install it into the project's environment:\n  pip install vulture",
    ),
];

/// What to say when `tool` is not installed.
fn install_hint(tool: &str) -> &'static str {
    ANALYSIS_TOOLS
        .iter()
        .find(|(name, _)| *name == tool)
        .map(|(_, hint)| *hint)
        .unwrap_or("")
}

/// One whole-program analysis to run, and where.
struct DeadCodeJob {
    /// The name `[tools]` resolves it under, and the name in the report.
    tool: &'static str,
    root: PathBuf,
}

/// Which analyses apply to `target`.
///
/// A file names its own language, so exactly one applies. A directory can hold
/// several projects, and running each is the same thing `poly check` does with
/// its per-language linters -- answering about one of three languages in a
/// monorepo would be a subset nobody asked for.
///
/// Every root is found by walking *up*. A marker below the target is not found,
/// which is the same limitation `go_analysis_root` always had: the question is
/// "which project is this path part of", and a project below it is a different
/// one.
fn dead_code_jobs(target: &Path, config: &poly_core::Config) -> Vec<DeadCodeJob> {
    let language = if target.is_dir() {
        None
    } else {
        config.language(target)
    };
    let wanted = |candidates: &[&str]| match &language {
        Some(found) => candidates.contains(&found.as_str()),
        None => true,
    };

    let mut jobs = Vec::new();
    if wanted(&["go"]) {
        if let Some(root) = go_analysis_root(target) {
            jobs.push(DeadCodeJob {
                tool: "deadcode",
                root,
            });
        }
    }
    if wanted(&["typescript", "javascript"]) {
        if let Some(root) = js_analysis_root(target) {
            jobs.push(DeadCodeJob { tool: "knip", root });
        }
    }
    if wanted(&["python"]) {
        if let Some(root) = python_analysis_root(target) {
            jobs.push(DeadCodeJob {
                tool: "vulture",
                root,
            });
        }
    }
    jobs
}

/// Code nothing reaches, for whichever projects the path belongs to.
///
/// Its own subcommand rather than another linter in `poly check`, and the line
/// between them is what each question is worth being wrong about. `unused` asks
/// whether anything in the package names a symbol, which is cheap and true or
/// false on its own; these tools build the reachability graph from every entry
/// point and ask whether anything runs it, which takes as long as a build and
/// is *false* for every exported symbol in a library — nothing in the project
/// calls it, and the callers are somebody else's repo. A gate that fails on
/// that would be a gate every library turns off, so this is a thing you run.
///
/// Three tools, one question. Go has `golang.org/x/tools/cmd/deadcode`, JS and
/// TS have knip, Python has vulture; poly runs whichever the path calls for and
/// implements none of them (R7, A6). None is managed: each has to match the
/// toolchain that builds the project, and a pinned download would be the wrong
/// version of the right tool.
fn cmd_deadcode(rest: &[String]) -> Result<i32> {
    let target = rest
        .iter()
        .find(|arg| !arg.starts_with('-'))
        .map_or_else(|| PathBuf::from("."), PathBuf::from);
    let target = target
        .canonicalize()
        .with_context(|| format!("{}", target.display()))?;
    let config =
        poly_core::Config::discover(&target).unwrap_or_else(|_| poly_core::Config::empty());
    let jobs = dead_code_jobs(&target, &config);
    if jobs.is_empty() {
        eprintln!(
            "nothing to analyse at {}: no go.mod or go.work above it, no knip in a \
             node_modules/.bin above it, no pyproject.toml, setup.py or setup.cfg above it",
            target.display()
        );
        return Ok(2);
    }

    let mut issues = Vec::new();
    let mut failed: Vec<String> = Vec::new();
    let mut ran = 0usize;
    for job in &jobs {
        let Some(cmd) = dead_code_tool(job, &config, &target) else {
            eprintln!("{} is not installed. {}", job.tool, install_hint(job.tool));
            continue;
        };
        // One tool failing is not a reason to throw away another's answer:
        // a monorepo where npm install has not been run still has a Go module
        // worth asking about. Same policy as `poly check`.
        let found = match job.tool {
            "deadcode" => poly_tools::run::deadcode_module(&cmd, &job.root),
            "knip" => poly_tools::run::knip_project(&cmd, &job.root),
            // The only one poly has to hand a file list to; see
            // `vulture_files` for what pointing it at a directory costs.
            "vulture" => python_sources(&job.root)
                .and_then(|files| poly_tools::run::vulture_files(&cmd, &files)),
            other => unreachable!("{other} has no runner"),
        };
        match found {
            Ok(found) => {
                issues.extend(found);
                ran += 1;
            }
            Err(err) => {
                eprintln!("{}: failed — {err:#}", job.tool);
                failed.push(job.tool.to_string());
            }
        }
    }

    if let Ok(base) = std::env::current_dir().and_then(|d| d.canonicalize()) {
        let mut configs = poly_core::ConfigCache::new();
        // The same two filters `poly check` applies, so a symbol silenced in
        // poly.toml stays silent here. Nothing else about this command is a
        // lint, but "which findings did I ask to stop seeing" is one question
        // with one answer.
        issues.retain(|found| {
            !configs.for_file(&found.file).lint_ignored(
                &found.file,
                found.issue.source,
                &found.issue.code,
            )
        });
        for found in &mut issues {
            if let Some(severity) = configs
                .for_file(&found.file)
                .lint_severity(found.issue.source, &found.issue.code)
            {
                found.issue.severity = severity;
            }
        }
        for issue in &mut issues {
            issue.file = relative_to_base(&issue.file, &base);
        }
    }
    issues.sort_by(|a, b| {
        (&a.file, a.issue.line, a.issue.col).cmp(&(&b.file, b.issue.line, b.issue.col))
    });
    // The records themselves rather than a `report::Check`: this command has no
    // coverage to report -- it says its own piece about a tool it could not
    // find, in that tool's own install instructions -- and no shape but text,
    // so all a `Check` would carry here is fields nothing reads.
    let out: String = issues
        .iter()
        .map(|found| report::render_issue(found, false))
        .collect();
    print!("{out}");
    // "could not answer" is not "nothing to report", so a tool that was
    // missing or broke outranks a clean run.
    if ran == 0 || !failed.is_empty() {
        return Ok(2);
    }
    Ok(if issues.is_empty() { 0 } else { 1 })
}

/// The binary for one job: `[tools]` first, then wherever that tool lives.
///
/// knip is looked for in the project rather than on PATH because that is where
/// npm puts it; the other two are toolchain binaries and live on PATH.
fn dead_code_tool(job: &DeadCodeJob, config: &poly_core::Config, target: &Path) -> Option<PathBuf> {
    // A `[tools]` entry decides first, exactly as it does for a language
    // server, so a project pinning its own build is honoured.
    if config.tools.contains_key(job.tool) {
        return poly_tools::resolve(job.tool, config, false)
            .command()
            .map(Path::to_path_buf);
    }
    match job.tool {
        "knip" => poly_tools::project::knip(target),
        other => poly_tools::find_on_path(other),
    }
}

/// Was this tool one `poly tools install` was ever going to fetch here?
///
/// Naming a tool asks about that tool, so failing to resolve it is a failure.
/// A bare `poly tools install` is a sweep, and a tool with no managed build for
/// this platform is not a failed download -- it is one poly never downloads
/// anywhere (terraform, clang-format, swift-format, which must match the
/// project's own toolchain) or not on this one (swiftlint has no Linux build,
/// shellcheck no Windows one). Counting those made the sweep exit 2 on every
/// machine that had not installed all three by hand, which is most of them, and
/// it is why Tool Sync's download gate could never pass on a Linux runner.
///
/// Same policy as `batch::resolve_targets`: naming something beats the filter,
/// and the sweep's case is not that one.
fn installable(name: &str, explicit: bool) -> bool {
    explicit
        || poly_tools::tool(name)
            .and_then(|t| t.asset(t.version, poly_tools::current_platform()))
            .is_some()
}

fn cmd_tools(rest: &[String]) -> Result<i32> {
    let action = rest.first().map(String::as_str).unwrap_or("list");
    // Absolute: from "." discovery stops at the working directory, so a pin in
    // the repo's poly.toml went unseen from a subdirectory, and the path it
    // printed ("././x.jar") meant nothing to the editor that asked.
    let config = poly_core::Config::discover(&std::env::current_dir()?)?;
    match action {
        "list" => {
            for tool in poly_tools::TOOLS {
                // Offline: list reports state without triggering downloads.
                let state = match poly_tools::resolve(tool.name, &config, true) {
                    poly_tools::Resolved::Managed(p) => format!("managed {}", p.display()),
                    poly_tools::Resolved::Path(p) => format!("PATH {}", p.display()),
                    poly_tools::Resolved::Pinned(p) => format!("pinned {}", p.display()),
                    poly_tools::Resolved::Disabled => "disabled".to_string(),
                    poly_tools::Resolved::OffByDefault => "off by default".to_string(),
                    poly_tools::Resolved::Missing(_) => "not installed".to_string(),
                };
                println!("{:<12} {:<8} {}", tool.name, tool.version, state);
            }
            Ok(0)
        }
        "install" => {
            let explicit = rest.len() > 1;
            let names: Vec<&str> = if explicit {
                rest[1..].iter().map(String::as_str).collect()
            } else {
                poly_tools::TOOLS.iter().map(|t| t.name).collect()
            };
            let mut failed = 0;
            for name in names {
                match poly_tools::resolve(name, &config, false) {
                    poly_tools::Resolved::Managed(p) => println!("{name}: {}", p.display()),
                    poly_tools::Resolved::Path(p) => println!("{name}: on PATH, {}", p.display()),
                    poly_tools::Resolved::Pinned(p) => println!("{name}: pinned {}", p.display()),
                    poly_tools::Resolved::Disabled => {
                        println!("{name}: disabled in {}", config.tool_source(name))
                    }
                    // Not downloaded even when named. Fetching a binary poly
                    // would then never invoke is the confusing outcome; the
                    // one line that makes it run is the useful answer.
                    poly_tools::Resolved::OffByDefault => println!(
                        "{name}: off by default — add `{name} = \"on\"` under [tools] to use it"
                    ),
                    poly_tools::Resolved::Missing(reason) if installable(name, explicit) => {
                        eprintln!("{name}: FAILED — {reason}");
                        failed += 1;
                    }
                    // Said out loud, because silence would read as installed.
                    poly_tools::Resolved::Missing(reason) => println!("{name}: skipped — {reason}"),
                }
            }
            Ok(if failed > 0 { 2 } else { 0 })
        }
        other => bail!("usage: poly tools <list|install> [tool...] (got {other:?})"),
    }
}

fn bench(path: &Path, iters: usize) -> Result<()> {
    let text = std::fs::read_to_string(path)?;
    // First call initializes engine config and warms caches; measured separately.
    let cold = Instant::now();
    poly_engines::format_file(path, &text)?;
    let cold_ms = cold.elapsed().as_secs_f64() * 1000.0;

    let mut samples: Vec<f64> = Vec::with_capacity(iters);
    for _ in 0..iters {
        let t = Instant::now();
        let out = poly_engines::format_file(path, &text)?;
        samples.push(t.elapsed().as_secs_f64() * 1000.0);
        std::hint::black_box(out);
    }
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let pct = |p: f64| samples[((samples.len() as f64 - 1.0) * p) as usize];
    println!(
        "file={} bytes={} iters={} cold_ms={:.1} min_ms={:.1} p50_ms={:.1} p95_ms={:.1}",
        path.display(),
        text.len(),
        iters,
        cold_ms,
        samples[0],
        pct(0.50),
        pct(0.95),
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sweep_does_not_fail_on_tools_poly_never_downloads() {
        // These three have to match the project's own toolchain, so no platform
        // has a managed build for them. Counting them made `poly tools install`
        // exit 2 on any machine missing one -- including every Linux runner,
        // which is what Tool Sync's download gate ran on.
        for name in ["terraform", "clang-format", "swift-format"] {
            assert!(!installable(name, false), "{name} in a sweep");
            assert!(installable(name, true), "{name} asked for by name");
        }
        // The gaps that are the platform's rather than the tool's read the same
        // way: swiftlint's Linux build would not run without a Swift toolchain,
        // so the registry ships none.
        assert_eq!(
            installable("swiftlint", false),
            poly_tools::current_platform().starts_with("darwin"),
        );
        // Non-vacuity: a predicate stuck at false would pass everything above.
        // actionlint because it is one of the few with a build on all six
        // platforms, so this cannot start depending on where it runs.
        assert!(installable("actionlint", false));
    }

    /// A project that brought its own JavaScript linter keeps it, and poly's
    /// embedded one steps back over exactly those files.
    ///
    /// The failure this prevents is the hadolint double-report: two tools on
    /// one file, two codes and two levels for the same defect, and `--fail-on`
    /// deciding by whichever spoke first. Only the JavaScript engine defers --
    /// nothing in the project can take Python away from ruff -- so a
    /// `.py` beside it is the control.
    #[test]
    fn a_project_with_eslint_keeps_eslint() {
        // Two projects rather than one project before and after: detection is
        // memoized per directory for the process, exactly as a real run wants
        // it, so "the same folder, now with eslint" is a question no `poly
        // check` ever asks.
        let dir = tempfile::tempdir().unwrap();
        let (plain, owned) = (dir.path().join("plain"), dir.path().join("owned"));
        std::fs::create_dir_all(&plain).unwrap();
        // Both halves of `project::eslint`: the binary and a config, because
        // eslint turns up as somebody else's transitive dependency in projects
        // that never chose it.
        std::fs::create_dir_all(owned.join("node_modules").join(".bin")).unwrap();
        std::fs::write(
            owned
                .join("node_modules")
                .join(".bin")
                .join(if cfg!(windows) {
                    "eslint.cmd"
                } else {
                    "eslint"
                }),
            "",
        )
        .unwrap();
        std::fs::write(owned.join("eslint.config.js"), "export default [];\n").unwrap();

        assert_eq!(
            lint_engine("typescript", &plain.join("a.ts")),
            Some("deno_lint")
        );
        assert_eq!(lint_engine("typescript", &owned.join("a.ts")), None);
        assert_eq!(
            lint_engine("python", &owned.join("b.py")),
            Some("ruff"),
            "only the JavaScript engine defers to a project tool"
        );
    }

    #[test]
    fn issue_paths_collapse_to_one_shape() {
        // A real directory, because the normalization resolves symlinks; the
        // cwd stays untouched so this cannot race other tests in the process.
        let base = std::env::temp_dir()
            .join("poly-relpath-test")
            .canonicalize()
            .or_else(|_| {
                let d = std::env::temp_dir().join("poly-relpath-test");
                std::fs::create_dir_all(&d).and_then(|()| d.canonicalize())
            })
            .unwrap();
        std::fs::create_dir_all(base.join("sub")).unwrap();
        std::fs::write(base.join("sub").join("a.py"), "").unwrap();

        // The three shapes real tools hand back for one and the same file.
        let want = PathBuf::from("sub/a.py");
        let abs = base.join("sub/a.py");
        assert_eq!(relative_to_base(&abs, &base), want, "ruff, absolute");
        let dotted = Path::new("./sub/a.py");
        assert_eq!(relative_to_base(dotted, &base), want, "shellcheck, ./x");
        let bare = Path::new("sub/a.py");
        assert_eq!(relative_to_base(bare, &base), want, "the walk, bare");

        // Outside the base there is no relative form worth printing, and a path
        // that does not resolve keeps whatever the tool said minus the "./".
        let outside = base.parent().unwrap().to_path_buf();
        assert_eq!(relative_to_base(&outside, &base), outside);
        assert_eq!(
            relative_to_base(Path::new("./gone.py"), &base),
            PathBuf::from("gone.py")
        );
    }
}
