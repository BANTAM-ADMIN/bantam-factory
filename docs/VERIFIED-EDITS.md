# Making and checking several edits

Start Bantam in the project directory. The shell starts there on each call.
Use relative paths. A directory change in one call does not carry over to
the next. Each new Python process needs its own imports.

If an absolute directory would take a command outside the workspace,
Bantam rejects the command before launch. When the same name belongs to
a real top-level directory in the project, the error can suggest a relative
path. For example, if the project contains a `converters` directory,
a mistaken `cd /converters` can prompt a suggestion to use
`cd converters && python3 -m unittest`. Review the suggested directory
before retrying. Bantam leaves the original request untouched and checks
any new command independently.

## Pick the right scope

For independent defects, describe the behavior that should hold in each
module. For example, ask Bantam to repair the documented behaviors in your
conversion utilities, keep the public interface unchanged and run the
existing suite.

The default `BANTAM_PATCH_ACTION=auto` setting offers a guarded `patch`
when the request describes independent changes. It can apply 1 to 16 exact
replacements across files at once. Each old fragment must identify a single
location in the original file, with a line number when necessary. Overlapping,
ambiguous or out-of-scope edits can reject a batch. Read the failure and
refresh the affected files before retrying. Several batches are separate
transactions.

For a shared bug, start with the failing behavior and find its common cause.
For a single symbol rename, specify the project boundary, references to
migrate and behavior to preserve. Review the diff for unrelated changes and
look for leftover references. Run the tests that exercise the changed paths.

## Read related files together

For a task with several independent changes, native Qwen can request up to
six small text files at a time with `read_files` when both `inspect` and
`read_file` are available. Each path still goes through the normal checks
for workspace access, file size and visible lines. To follow up on a large
file, request only the next unread range. Use `inspect` when the next step
combines different kinds of lookups.

For a mixed batch, Bantam budgets space for small results first and gives
the remaining space to longer ones. Results still appear in request order.
If a file is cut short, follow the next unread line shown in its preview.
A request for a single line too long to fit may show a partial preview.
That preview does not count as a complete line.

A final newline ends the last row. For example, `one\ntwo\n` has two rows
and `one\ntwo\n\n` has a third, empty row. An empty file has zero rows.
Restoring older checkpoints preserves the real lines read from unchanged
files and drops the extra row older versions could display at the end.

A simple model request such as `head -n 8 src/cart.py` or `cat README.md`
can use the same file reader. The result is a numbered preview. There is
no shell exit status and the preview cannot count as a test. This shortcut
is limited to one plain relative path. Pipelines, redirections and commands
with additional arguments retain the usual shell rules.

Use the tool log to check how much work the agent did. One model call can
request several reads. Grouping those requests reduces waiting between calls.
All the same files still have to be inspected.

## Starting a local model after a GPU handoff

The native Qwen client asks the server to render the prompt and count its
tokens before sending the next generation request. On loopback, each of
these two checks can wait up to 30 seconds for a local worker to become
available. A shorter model timeout still applies. The checks return as soon
as the server answers. Each runs once and can be cancelled.

For remote servers the default remains five seconds per check. An explicit
`contextPreflightTimeoutMs` in the JavaScript client takes precedence in
both cases. A wait cannot recover a crashed worker or a GPU that remains
occupied past the limit. Inspect the service before restarting the task.

## Check documented Python examples

In native Qwen chat, the agent can call `check_python_examples` when a
request mentions docstrings, doctests or worked examples and it has edited
Python sources. This shortcut requires the shell tool, offline Docker and
Python 3 in the image. It sends an ordinary shell action through the existing
executor. It does not grant a new permission.

For a series of successful Python patches, the model can see a reminder
to run the example check once after the edits. This reminder appears only
when the check and the shell are both available. It does not run a test or
establish that any behavior passed.

If no verification command is configured, the agent looks for a project
suite or a check the user specified. In a project without a suite, it can
exercise the changed behavior directly. Review the command and result in
the log. Avoid running the same examples again by hand unless you need to
investigate a failure or test another case.

A small module might contain this example.

```python
def doubled(n):
    """Return twice the input. doubled(4) == 8."""
    return n * 2
```

The check reads literal calls and comparisons in docstrings of top-level
functions. It also understands simple one-line `>>>` calls followed by a
literal expected value. It runs the edited modules and their functions,
so the normal restrictions on running project code apply. The examples
supply literal arguments. Do not rely on it for fixtures, complex doctest
sessions, imports across packages or tests that need other services.

If a custom inline check encounters a rejected directory or a missing
Python name while the example checker is available, the model receives
a reminder about the checker and fresh shell processes. A missing name
may also point to a real defect. Inspect the traceback before changing
the check.

After a complete check across several modules, a short default reply
can give the number of files, examples passed and calls skipped. Ask
for more detail or a different format when you need it. The report
only covers the examples the checker recognized. A count of files or
examples cannot tell you how many distinct defects the agent fixed.

For a short, non-interactive request that calls for extra tests or a
particular reply, Bantam can show the model the original request again
after a successful example check. The reminder keeps the user's role.
It adds no project text, grants no permissions and never counts as a test.

The shell log keeps the generated checker command. In the model's
view, Bantam can replace the echoed command with the checker name.
It keeps the working directory, exit code, output and any errors.
If a long command was clipped, Bantam checks that the entire result
is still present before shortening the echo.

The current scope is at most 64 eligible relative Python paths and 256 KiB
per module. Hidden paths, links and paths with unsupported characters are
excluded or rejected. A module with no supported examples fails the check.
The command reports the number of examples it ran and any unsupported calls
it recognized. A passing subset can miss a bug. Run the requested project
suite and test boundary conditions separately.

If an import or example raises `SystemExit`, even with status zero, the
batch fails. A completed run with no recognized skips prints a short
summary so the agent can move on to other checks without recreating
the same examples by hand.

The model sees the check result, including errors and skipped examples.
Bantam omits the repeated checker source from the model’s view when it
exactly matches the command. The original command stays in the run log.

## Replace a dependency without changing behavior

Check what the old helper does with intermediate values. For example,
if a normalizer trims whitespace and then removes a prefix, reversing
those operations can change the result for a name with leading spaces.
Check an ordinary case and one where the order matters.

For a refactor of one named Python function without a configured test
runner, Bantam can recognize two different inputs in the same successful
process. After the last edit, put the import and direct assertions first.
For example, if `labels.clean` strips spaces before removing a prefix,
try a shell check like this one.

```sh
python3 -c "from labels import clean
assert clean('red') == 'red'
assert clean('  tag:blue ') == 'blue'"
```

This check only covers the inputs you ran. It does not replace a project
test suite or check what happens when users run a command. For a CLI,
also check the output and exit status for valid and invalid arguments.

## Keep the same behavior while speeding up Python

**Experimental on this branch.** A short comparison can reveal a behavior
change before a full test run. Repeated edits in response to failures can
still exhaust the available turns or undo a good change. Use a disposable
workspace and review the final diff and test results.

Tell Bantam which behavior matters and how to test it. For example, in
a workspace with a pure function that counts changes in a list of scores,
try this request.

> Speed up `count_changes` in `scores.py` while keeping the same behavior.
> Verify with Python. Check repeated scores and an empty list. Run the
> existing tests too.

Start a fresh session with the `qwen4-native` profile and the Docker shell
with networking disabled. The image must provide Python 3. The model can
choose a paired check for this kind of request.

1. Before editing, `sample_integer_function` imports the original module
   and records up to 24 list results. The model supplies a short list. The
   helper tries variations including empty, repeated and reordered inputs.
2. After an edit, `compare_integer_function` runs the edited module in a
   new process on the same accepted inputs. It can report both a list
   mismatch and an iterator mismatch in one result.

In an unattended, single-agent run, requesting the first step can also
schedule the second after a successful direct edit to the same file.
Each eligible edit can trigger another comparison while the sample is
active. Each comparison uses a turn and follows the normal shell checks.
Interactive sessions use an explicit comparison. Resuming a previous
session does not restore its sample.

Both actions use the ordinary shell permissions and run project code.
Only use them on modules that are safe to import and deterministic functions
that are safe to call on the generated inputs. The helper accepts a simple
Python filename at the workspace root and a public function taking a list
of integers or fixed-width integer tuples. It allows up to two extra integer
arguments. The result must be a boolean or an integer that JavaScript can
represent exactly within its safe range.

The same check also tries an iterator over the first item and an
iterator over the whole list. With one item it tries just one iterator.
This catches changes to functions that read the input twice. If the
function is unsafe on these inputs, use a custom check instead.

The helper skips cases where the original raised an exception. Test any
required error behavior separately. If a previously accepted call raises
an exception, changes its input or returns a different value or type, the
comparison fails. The snapshot is local to the current run. It cannot
replace a requested test suite or demonstrate equivalence on all inputs.

The helper includes a short timing comparison. Use it only if the
function can safely take a list of 128 items with small integer offsets.
It repeats the supplied rows in order, adding one to each integer for every repetition
and capping values at 1,000,000. It uses exactly the same input on both
versions, with a fresh list for each call. It makes one warm-up call
and reports the median of five timed calls. Input construction, imports
and verification stay outside the timed region.

The optional timing step has a 250 ms budget in each process. If the
original rejects the timing input or runs out of time, the comparison
reports that timing was skipped. A different result or a mutation of
the input fails the check. An edited version that cannot finish the
matched timing check also fails. A ratio above one means the edited
function was faster on this sample. For very short calls, expect noise.
Run any required tests and measure large workloads separately.

To check the helper itself, use Node.js 20 or later and Python 3 on Linux.
From a clean checkout, run the focused tests with no model server required.

```sh
npm ci
node --test test/python-sequence.test.js
```

The tests cover input changes, iterator consumption, time limits and
rejection of stale or malformed results. They exercise the helper in
isolation. They cannot predict whether a model will make an appropriate
repair after a mismatch.

## Check each stage of a frequency count

For a report of the most frequent categories, this command groups equal
lines, counts each group and sorts the counts.

```sh
cat categories.txt | sort | uniq -c | sort -rn
```

For a recognized pipeline like this, the executor uses `pipefail`. A missing
input now yields a failed command, even when the last sort succeeds.
The exit status tells you whether the stages ran successfully. Check the
source coverage and tie rule separately before relying on the ranking.

## Verify the saved result

Name the deliverable and its constraints. For example, ask for a plain-text
report with exactly two lines, one per department. Read it back and compare
its values with the source. When generating a file changes the workspace,
run the final check as a separate read-only action.

On a completion attempt, Bantam can flag a missing or stale output. For an
explicit line count attached to a named relative path, it can also flag a
mismatch in small regular text files up to 128 KiB. A final newline ends
the last record. A second trailing newline adds a blank record. The check
handles CRLF and LF, skips binary data and does not follow symbolic links.

These bounded reminders are a chance to repair the work. A final answer,
an exit code and a passing project test each tell you something different.
For a release, verify the saved artifact independently and keep the result
with the version you tested.

### Testing the edited code

Use the real module when you check a change. After an edit, Bantam can
remind you to import it when an inline Python or Node command defines a
named function. Independent test helpers are useful for computing expected
results. The reminder is advisory and leaves the check and its result intact.

### When a step writes files

A data export can change a workspace while leaving all source files intact.
Bantam reports created files and asks for a separate check of the saved
result. A command that changes the tracked workspace cannot certify its
own output. Operator-declared report directories keep their existing rules.

Long edits still count toward elapsed time. When the editor confirms a
successful change, elapsed time alone no longer triggers an instruction to
reread the file. Repeated missing or ambiguous targets still prompt a reread.

## Context during a long edit

With native Qwen tools on a compatible local server, Bantam can put the
initial tool definitions before the assignment. The server can reuse those
tokens across requests. Each job still receives its own instructions,
repository information and tool results.

When the agent asks for a project map partway through an edit, the reply
stays at that point in the conversation. A changed map is shown when it
becomes available. Bantam keeps the earlier messages and tool call IDs
stable where possible. If a query falls out of the history window, Bantam
restores the current map.

Look at the fresh input count on the next request to measure the effect.
The server can still discard cached input, and a smaller request does not
guarantee a faster or more accurate result.

## Keep a test for a teammate

Save the `doubled` function above in `units.py`. With Python 3.9 or newer
on the host, preview a regression test from the project root.

```sh
bantamfactory save-examples units.py
```

Read the captured arguments and expected results. The preview only
parses source files. It does not import the project or contact a model.
To keep the test, supply a new filename at the project root.

```sh
bantamfactory save-examples units.py --out test_units.py
```

The command refuses to replace an existing file. It captures the current
examples once. If someone later changes both the function and its
docstring, the saved test still checks that `doubled(4)` returns `8`.

**Running the saved test executes project code.** Review it first and use
a trusted checkout or a disposable sandbox. The test uses the Python
standard library and runs without Bantam.

```sh
python3 -I -B test_units.py
```

One `unittest` method runs a subtest per example. A failure shows the
module, function and arguments. To test the example above, change the
multiplier in a scratch copy to `3`. The test should report `12 != 8`.

You can list several relative Python paths or use `--workspace DIR`.
Choose self-contained modules without package-relative imports. Export
accepts up to 64 files, 256 KiB each and 4 MiB combined, subject to a
command length limit. It rejects symlinks and any module without a
supported example. The skip count covers recognized calls the parser
could not convert. Unrecognized prose may contain further requirements.
Keep the existing project tests and add cases for uncovered behavior.

## Working from a large source

For a versioned manual, name the revision you want to implement. Ask for
a source for each setting. Search can locate the relevant clauses across
documents. Read the surrounding text to distinguish current values from
historical examples and follow any requirements to read entire files.

For a count or ranking, have the agent compute the result over the entire
input. A preview or a bounded list of search hits can omit later records.
Check how the agent handles ties, blank lines and records at the end of the
file before accepting the output.
