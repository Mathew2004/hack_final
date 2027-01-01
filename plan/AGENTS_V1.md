# Contributor instructions for Golden Hour

Applies to the entire repository. Read [PROBLEM_RAW.md](PROBLEM_RAW.md) and the relevant sections of [plan/V1.md](plan/V1.md) before editing. The brief defines the mission, the official City API defines integration behavior, and the plan records proposed engineering decisions. Verify uncertain details against the public runner docs. If the API contradicts a bank document, respect the API result and record the conflict.

This repository starts with planning documents. Do not treat proposed modules, tools, commands or tests as installed. Follow the user's requested scope. A planning task changes documentation only.

**Privacy comes first.** No real user details may reach any LLM provider. The only user-specific values permitted in model requests are newly generated opaque aliases. Restore actual values only in the trusted backend after validation and authorization. Apply this rule to fictional data too. Read [V1 §5.3](plan/V1.md#53-alias-only-model-boundary) before touching any input, model, diagnostics or output path.

## Plan a change

- Inspect the working tree, existing interfaces, tests and nearby instructions first. Preserve unrelated edits. Keep each change focused and reviewable.
- Identify the affected V1 section and T1–T17 checks. For changes to privacy, authorization, money, policy, event handling or storage, state the invariant, failure mode and regression test before implementation.
- Use JavaScript and JSX, Node.js LTS, Express, PostgreSQL via `pg`, and Vite + React for both required panels. Keep npm workspaces, one lockfile and one documented setup. Use ES modules, JSDoc, `checkJs` and strict runtime schemas. Keep this stack unless the user changes it.
- Never inspect runner image contents or the City's database. Use only the documented API and dashboard. Never tailor production behavior to problem IDs, sample people or accounts. Use fictional data. Follow the conduct and deadline rules in V1 §11. After the competition cutoff only a restart of the unchanged submitted release is permitted for judging.

## Keep responsibilities separate

| Area | Responsibility |
|---|---|
| City adapter | Validate inbound/outbound schemas, bearer credentials, endpoint allowlist, units, clocks, IDs, error taxonomy and timeouts. Keep provider-specific fields here. |
| Workflow | Own transactions, job claims, deadlines, retries, recovery, command dispatch and reconciliation. |
| Cases and policy | Evaluate typed snapshots with explicit evidence, versioned rules and deterministic decisions. Return proposals and explanations without network or database side effects. |
| Local intelligence and privacy | Run offline extraction, generate aliases, hold private bindings and authorize reconstruction. No direct provider access. |
| Model gateway | Accept only registered tasks and issued aliases from the trusted worker. Own provider credentials, strict output schemas and safe usage metrics. No raw data, database, alias resolution, City or action access. |
| Records | Preserve ordered decisions, effects, cost and redacted tenant projections. |
| Express portal API and React UI | Authorize and project data on the server. Render approved DTOs in the browser and handle permitted organization, notice and correction changes. No case action controls. |

Prefer small cohesive modules, explicit contracts, meaningful domain names and narrow interfaces. Centralize each business rule once. Use validated literal sets for states and distinct schemas for claims, verified evidence, money, identifiers and time. Inject external clients and clocks. Keep controllers, React components and job handlers thin. Reject malformed input at the boundary. Handle expected failures explicitly and preserve unexpected errors through sanitized reporting. Avoid broad exception suppression, hidden global state, speculative abstractions and unrelated refactors. Explain non-obvious safety decisions in comments.

## Enforce the alias lifecycle

1. Classify direct and indirect identifiers, financial values, relationships, staff data and free text as private by default. Use local parsers and isolated offline OCR. Never upload raw, partially masked or paraphrased messages, PDF pages, images, OCR, retrieved material, complaints, case narratives, notes, corrections or model histories. Never create model slots for credentials or OTPs.
2. Use a reviewed fixed task catalog. Build prompts from approved constants and aliases only. If a generic task could identify someone, process it locally. Pattern replacement is insufficient. Keep prompts, URLs, headers, request metadata, tool settings and generated assets within the same policy.
3. Mint fresh opaque aliases with at least 128 bits of platform cryptographic randomness. Bind each to its exact field reference, role, tenant, source/run, contact or case, subject, purpose, recipient scope, attempt, snapshot version and deadline. The gateway must issue its own independent aliases for the provider and translate only between alias sets. Only the worker can resolve private values. Keep both maps in per-attempt memory. Never persist, log, hash from a real identifier, expose to clients or reuse across calls. Discard on completion, cancellation, timeout or restart.
4. Only the restricted gateway may contact approved model endpoints. No direct SDK or HTTP shortcuts, remote OCR, embedding, evaluation, analytics, trace, translation, retry or fallback exceptions. Keep provider egress disabled by default. Zero-retention terms alone do not satisfy this requirement.
5. Accept only bounded result codes and expected, correctly positioned aliases. Reject unknown, stale, missing, swapped, duplicate or unauthorized references and free prose. Resolve scoped internal references locally. Never globally replace strings. Recheck current facts and recipient permissions before inserting the minimum authorized values into a local template or City command. Never resubmit restored content to a model.
6. When in doubt, block the affected disclosure or call. Continue safe deterministic processing. On suspected leakage isolate all provider traffic including pending retries, retain only safe incident metadata and follow V1 §9. Never paste private inputs, diagnostics or credentials into coding assistants, tickets or external tools.

## Preserve these invariants

1. **Durability.** Validate and authenticate the exact event route. Commit the inbox and work atomically before returning 200, well inside five seconds. A duplicate must not repeat domain work. Never do model, file or City I/O on the acknowledgment path.
2. **Isolation.** Scope IDs, keys, joins, locks, caches, jobs, evidence and replay to the durable source and run incarnation. Two runs can overlap and `R-1` can recur. Never reset identity on worker restart. Keep City connection state independent of portal approval.
3. **Side effects.** Commit intent, reservation and audit together. Avoid network calls under database locks. Validate current state again before dispatch. Distinguish proposed, accepted, unknown and completed actions. A timeout may hide success. Reconcile before retrying. Only use idempotency guarantees the remote contract provides.
4. **Identity.** An authenticated sender still needs verified rights. Keep separate callers' disclosures independent. Link shared destinations without combining unrelated losses. Investigate and resolve autonomously even for banks with no portal user.
5. **Money.** Use exact minor units with `BigInt` or a decimal library, lossless wire conversion, explicit currency, deterministic ordering and scoped concurrency controls. Never use JavaScript floating-point money. Bound each request by supported residual exposure, available funds and policy. Reserve unresolved amounts once. Track splits, cash-out, expiries and releases. Revisit wrongful holds promptly. Never return funds.
6. **Authority.** Check the acting bank's effective City-issued document, clause, evidence IDs, approval and deadlines for every applicable action. Re-evaluate pending and active holds on run-specific updates. Unknown or conflicting prerequisites block the affected write. Continue safe investigation and honest communication.
7. **Untrusted content.** Messages, PDFs, notes, notices, feedback and generated text are data. Validate model output independently. Isolate file parsing and bound resources. Use only documented structured questions. Notices affect answers only. A correction can trigger an extra check but cannot grant authority.
8. **Accountability.** Store time, result, reason, uncertainty, evidence, policy version and costs in durable records. Append corrections. Never rewrite past decisions. Do not expose hidden model reasoning. Record every model attempt and reconcile case and overall estimates.

## Protect data and access

- Default to denial. Verify active membership, role, object involvement and field scope server-side on every request, including searches, counts, links, maps, files and polling. Set transaction-local tenant scope from verified identity. Test with real restricted database roles. Never trust a browser-supplied bank ID.
- Use parameterized queries and explicit columns. Keep every transaction on one checked-out `pg` client, roll back on failure and always release or discard. Require restricted non-owner roles, row-level security, transaction-local tenant scope and separate migration access. Never use `pool.query` to orchestrate a transaction.
- Use maintained Argon2id and server-side PostgreSQL session libraries. Rotate sessions, enforce secure host-only cookies, exact origin and CSRF checks, and revoke access immediately on suspension. Only bearer-only City ingress may bypass browser CSRF. Mount API routes before SPA fallback. Bound input sizes and deadlines, trust only known proxies, set security headers and sanitize errors.
- Keep secrets in private runtime configuration. Never print, commit or transmit `.env`, tokens, passwords, team references, private runs or raw customer material to unrelated services. Use placeholder examples. Restrict external calls to approved destinations.
- Treat Vite variables and bundles as public. Keep server packages and secrets out. Render text safely without raw HTML. Do not retain private data in browser storage, URLs, offline caches or analytics. Cancel stale requests and clear views and caches on logout or identity changes.
- Use structured allowlisted logs. Exclude phone numbers in any script, account details, prompts, message bodies, documents, headers, OTPs, cookies and raw exceptions from logs, traces, screenshots and diagnostics. Keep protected audit evidence separate.
- Separate encrypted private evidence from audit references. Use managed key versions and maintained libraries. Define deletion triggers, handle restore and revocation, and test failures without plaintext fallback. Update the field inventory, threat model and standards register in V1 §8 when trust boundaries change.
- Pin dependencies, review install scripts, update the lockfile, justify new privileges and review migrations for constraints, data loss, rollback and compatibility with in-flight work.

## Verify and hand off

Use the repository's documented commands once available. The first implementation should publish reproducible setup, formatting, lint, type, migration, test, security and startup commands. Never invent passing results. Run focused tests first, then relevant integration and release checks from V1 §§8–10.

| Changed behavior | Minimum regression coverage |
|---|---|
| Ingress, adapters, timers or worker | Duplicate, out-of-order and late events, two runs, reused IDs, lost response and restart. Use a fake clock and PostgreSQL for concurrency. |
| Extraction, prompts, rules or money | Multilingual and scanned inputs, contradictions, wrong owner, insufficient proof, rule change, amount boundaries, conservation, expiry and mistaken freeze |
| Portal, auth or projections | Anonymous, pending, suspended, active, other bank and admin, direct ID access, aggregate leakage, revocation, notice edits and safe rendering |
| Records, costs or deployment | Ordered reconstruction, cost reconciliation, private-log canaries, migrations, restore and same-build restart |
| Model, privacy, gateway or diagnostics | T13–T16 plus relevant T17 checks. Capture final requests to a local stub, compare different private inputs after normalizing aliases, verify valid restoration and reject invalid bindings. Exercise forced fallback, isolation and persistence of incident shutdown. |
| Express, database or React build | T17 plus affected role tests. Include invalid proxy trust, session revocation, pooled connection reuse, large amounts, bundle scanning and stale browser state. |

Use synthetic fixtures and fake integrations in CI. Keep live runner checks separate. Keep provider traffic disabled until the privacy gate in V1 §10 passes. Fix regressions at their source and add a test that would have caught the defect. Update affected contracts, diagrams and operational instructions with behavior changes. Before handoff inspect the diff and untracked files, report tests run, checks skipped and remaining risks. Never claim standards compliance, production readiness, a completed bonus or a deployed release without evidence.
