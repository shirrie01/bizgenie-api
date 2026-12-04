# Governance Canon v1.1 — Amendment A (DRAFT, NOT APPROVED): backend authority and orchestration

**Status:** DRAFT for founder review. Not in force until a founder-approved decision is recorded in Mission Control. Narrow scope: it reflects the architecture already accepted in operation (A0/A1) and removes only the clauses that conflict with it. It changes nothing else.
**Affects:** Governance Canon v1.1 clauses VI (backend authority boundary), VII (orchestration canonicalisation) and the single-provider/phase lock in IX. **Does not affect** the ten core laws, the monetisation guardrails, the response-contract rule, or Product Canon v2.

## Purpose
Canon v1.1 was written for a phase-1 stack in which the backend was execution-only and an external automation tool was the sole orchestrator. The accepted system owns durable execution state, credit and spend ledgers and workflow state machines in the API and its workers. The amendment replaces the superseded wording with equivalent safeguards so that determinism, durable evidence, customer authority, explicit approval and governance controls are preserved.

## A-1 Execution and system-of-record authority (replaces VI)
The API and worker services are the execution layer and the system of record. They:
1. validate input and enforce authentication, tenant/project/brand scope and authorisation on the server (never from client flags);
2. perform provider calls only through admitted, idempotent, fenced paths, with spend admission and rights checks;
3. persist canonical execution records and **event-based** credit and spend ledger entries (balances are derived; no mutable balance is authoritative);
4. expose derived read models; every customer-visible state is derived from durable records.
They must not: hide state outside durable records; accept enforcement decisions from the user interface or an external tool; call a provider outside an admitted flow; mutate the ledger other than through the ledger interface; introduce undocumented workflow variants.

## A-2 Canonical workflows (replaces VII)
There is one canonical, versioned, source-controlled definition per execution workflow, with finite recorded state transitions. External automation tools may trigger or observe a workflow but may not mutate canonical state or bypass its gates. Experimental or redundant variants are archived or marked non-canonical. A workflow change requires review, tests and the applicable acceptance gate.

## A-3 Provider selection (amends IX)
Retained: provider and model selection is server-owned and invisible to the customer; no customer-facing model selection; selection never depends on user type, performance or any hidden score; routing never alters a published response contract or breaks determinism. Superseded: the single-provider and phase-bound routing lock. A provider is enabled per capability only after its own approval (spend authority, rights and data-handling review, tested adapter).

## A-4 Preserved governance (explicit)
Determinism and traceability; durable evidence; **customer authority** (the customer reviews and approves; advisory and learning systems never publish, pause, modify or promote anything automatically); explicit approval gates; no hidden scoring; no performance-based capability unlocks; phase and acceptance gates and locks (A0/A1 locks, A2 HOLD) and Mission Control as governance authority.

## A-5 Unchanged
Revenue-share models remain deferred. Privilege tiers remain prohibited. The Creator Economy reintegration trigger recorded in Mission Control is preserved unchanged.

## Reserved: Amendment B (creative-quality gate) — NOT drafted for approval here
Creative-quality publication blocking stays **inactive** (the #278 module is pure, unwired and default-off) until a founder-approved Amendment B specifies all of: (1) documented, customer-visible criteria and reasons (no hidden scores); (2) founder-approved numeric thresholds; (3) evidence authority: who or what may evaluate each criterion, evaluator identity recorded, server-owned pinned policy digest; (4) a human override process (who may override, reason, audit trail, customer visibility); (5) confirmation that safety, compliance and rights checks remain mandatory independent of creative scores; (6) no capability unlocks or access changes driven by quality scores.

## Approval record (to be completed)
Decision reference (Mission Control): ______; approver: ______; date: ______; effective clauses: A-1, A-2, A-3.
