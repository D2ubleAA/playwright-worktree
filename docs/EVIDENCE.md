# Reading evidence and debugging failures

[Overview](../README.md) · [API](./API.md) · [Workflows](./WORKFLOWS.md)

## Task evidence

Start with [the receipt](TASKS.md#what-a-receipt-proves). A request can pin selected inputs, a particular artifact or both. Unpinned input identity remains unknown. No delivery acknowledgement is inferred from a browser report.

| Code                    | Next step                                                                                           |
| ----------------------- | --------------------------------------------------------------------------------------------------- |
| `LOCAL_INPUTS_MISMATCH` | Verify which worktree you opened. Compare generated files with the task.                            |
| `LOCAL_INPUTS_UNKNOWN`  | Match file names and options. Check for missing files, links and permission changes.                |
| `LOCAL_INPUTS_UNSTABLE` | Stop concurrent writes and check the [attempt counts](LOCAL.md).                                    |
| `REFERENCE_MISMATCH`    | Fetch the manifest and site from the build that the requester pinned.                               |
| `INPUTS_MISMATCH`       | Compare generated files and the configuration revision with the original task.                      |
| `INPUTS_UNKNOWN`        | Capture the same input selection on both sides. Check for an older manifest or missing revision.    |
| `INPUTS_UNSTABLE`       | Complete code generation before building and keep the selected files stable.                        |
| `WRONG_ATTEMPT`         | Check for duplicate, malformed or misplaced attachments. Upgrade the fixture and reporter together. |

## What is compared

1. A Vite build stamps an opaque ID into the HTML. The manifest contains the ID, base path and a file list with SHA-256 checksums computed from the build output.
2. The CLI takes an independent copy of the expected manifest for this run. The HTTP preflight checks the HTML marker, the exact HTML bytes and the same-origin script entries found in the document.
3. The Playwright fixture monitors main-document and script responses on top-level pages in its context. It compares response bodies with the reference, including observed lazy scripts. Each navigation tracks its own required entries.
4. After the test, the fixture waits for outstanding reads and attaches a JSON summary. The reporter counts all executed attempts, including retries. In strict mode a later successful retry cannot erase an earlier identity failure.

Checksums operate on decoded response bytes. Compression is fine when it preserves the original bytes. HTML modification by a hosting provider, edge personalization, script rewriting or injection can break the comparison. A matching document may come from any recorded HTML file in the same build under the configured base. This allows SPA fallbacks. Application tests still need to assert the intended route and state.

## An example

The browser loaded an entry at its expected URL, but the bytes differed from the build.

```json
{
  "schema": 1,
  "buildId": "cfc9291a-f66f-44de-8181-fbb0dd1e29dc",
  "status": "mismatch",
  "documents": 1,
  "scripts": 1,
  "externalScripts": 0,
  "issues": [
    {
      "code": "SCRIPT_CHANGED",
      "action": "The received script differs from the build. Check the asset directory and caches.",
      "resource": 0
    }
  ]
}
```

The optional `resource` is the zero-based index of a file in the trusted manifest's `files` array. Use the manifest locally to look up its path. An unexpected marker is reported only when it has the form of a UUID. The guard limits duplicate issue details to keep attachments small.

## Error codes

| Code             | Interpretation                                                      | First check                                                                    |
| ---------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `WRONG_ORIGIN`   | A main page reached a different origin or left the configured base. | Relative navigation and redirects, including SSO.                              |
| `WRONG_BUILD`    | The document's build ID is different.                               | The job or worktree that supplied the output.                                  |
| `HTML_CHANGED`   | The marker is correct but the HTML bytes changed.                   | Hosting rewrites, injected markup or stale HTML.                               |
| `MISSING_MARKER` | The marker is missing, empty or ambiguous.                          | The final document and Vite plugin.                                            |
| `UNKNOWN_SCRIPT` | A first-party script path is absent from the reference.             | The site's base path and asset upload.                                         |
| `SCRIPT_CHANGED` | The script bytes no longer match.                                   | Mixed deployments or cache inconsistencies.                                    |
| `MISSING_SCRIPT` | A declared entry did not produce a readable response.               | Blocked requests, early page closure or service workers.                       |
| `NO_DOCUMENT`    | No top-level document was observed.                                 | Call `page.goto` using the monitored context. Check filters and skipped tests. |
| `UNREADABLE`     | The verifier could not read a required response.                    | URL, status, timeouts, redirects, cache and service workers.                   |
| `NO_FIXTURE`     | A test attempt reached the reporter without usable guard evidence.  | Import the guarded test, or inspect a fixture setup failure.                   |

A mismatch takes precedence over missing evidence. The aggregate `browser.json` reports counts by attempt and by issue code. Find the per-test details in the `playwright-worktree.json` attachment, for example in Playwright's HTML report. Add an HTML reporter to the configuration to retain individual attachments. If the run failed in preflight, there is no browser stage. If the browser report is missing, check that `withWorktree` wrapped the final exported config and another tool did not replace its reporter array.

## Coverage boundaries

The standalone HTML reader targets the static output Vite produces. It handles quoted and unquoted attributes, common URL entities and numeric references. Unusual markup or unsupported encodings can produce an unverified result. Use standard UTF-8 output and inspect the original build when troubleshooting.

- A correct target can have failing application assertions. Read the Playwright result together with the identity result.
- The guard covers the top-level documents and first-party JavaScript it can observe during the test. Wait for the user-visible effect of lazy imports before ending the test. Resources fetched after teardown cannot be observed. Third-party scripts are counted separately. Iframes, workers, CSS, images, API responses and database state are outside the identity guarantee.
- The HTTP verifier checks declared entries. Browser observations add scripts requested during the test. It is possible for a script to execute before its bytes can be checked. There is no rollback of application side effects.
- A separate Playwright context, browser or process requires a separate observer. Client-only HTML replacement, such as a test that uses only `page.setContent`, does not produce a document response.
- Existing server settings are bypassed only in a managed configuration. Tests that require multiple services must provision dependencies separately. The preview serves manifest-listed files from loopback, with a fallback to `index.html` for HTML navigation. It is a test server.
- Treat the manifest and its source build as trusted inputs. The mechanism detects accidental mismatches. Only explicitly selected source files are inspected. The mechanism does not authenticate a publisher, sign a deployment or prove that a particular Git commit produced the build.
- The guard does not send telemetry. Guard JSON excludes full URLs, response content, request headers and filesystem paths. The manifest contains relative asset names. Restrict access to Playwright reports, logs, traces and screenshots according to your application's needs. Run only trusted build scripts, test code and configuration.

## Cleanup

The CLI closes the preview it created and removes its temporary build and reference copy during normal completion and handled failures. It does not stop any process on a user-supplied URL or an occupied port. Completed reports are intentionally retained under their run identifiers. CI can expire them using its own artifact policy. A forced OS termination can leave temporary files.

## Optional stylesheets

With `--stylesheets`, the preflight checks explicit same-origin stylesheet links, excluding disabled and alternate sheets. It does not recursively fetch CSS imports. The browser also compares stylesheets it actually receives, including lazy ones. The optional `stylesheets` counter is separate from the script count. Each navigation needs its own responses.

- `STYLESHEET_CHANGED` indicates bytes from a different build.
- `UNKNOWN_STYLESHEET` identifies an in-scope sheet absent from the reference.
- `MISSING_STYLESHEET` indicates incomplete evidence for an expected link.
