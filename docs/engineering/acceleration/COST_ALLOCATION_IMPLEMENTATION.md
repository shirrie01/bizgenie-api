
# Durable quoted-text result recovery (ACC-05)

`FencedGenerationWorker.persistOutcome` writes the provider's definitive outcome (`succeeded`, or `failed` with `definitive:true`) to the claim row (`state=recovery_required`, same fence/token) **before** settlement. A crash after the provider returned is then settled by any fresh worker from that stored original result: `_reconcile` finalizes it without calling the provider (idempotent, one debit/release, concurrent reconcilers serialised by the existing advisory lock). First writer wins; a different later result is refused (`EXECUTION_RESULT_CONFLICT`). The result is exposed to the customer only once the claim is `succeeded`.

Still not recoverable, by design: a process death between the provider returning and `persistOutcome` committing (the write cannot run inside the fenced submit transaction, which holds the claim row lock). That case, any non-definitive outcome, and any missing result stay `recovery_required` with the reservation held; nothing is fabricated or released. A provider-side lookup for text does not exist (`reconcile` returns unknown). No migration: uses the existing `result` column and legal state transitions.
