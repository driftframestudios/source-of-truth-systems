# AWS design review for plate storage

The [storage check](aws-plate-storage.md) answers a narrow question. Can this profile identify the expected account and inspect a suitable bucket and ledger? The rest of this guide describes a **reference architecture for a future upload service**. The public application continues to use its [current persistence options](database-choices.md).

![Reference design. A Viewer refusal stops before storage. An authorized upload writes bytes and a receipt, then a worker verifies the stored object.](images/aws/verification-flow.svg)

## Follow one synthetic attachment

1. **Identify the user.** A loopback server completes the Cognito sign-in with PKCE and keeps tokens server-side. The browser receives an opaque session. The AWS CLI profile belongs to the operator. The two identities serve different purposes.
2. **Decide access.** API Gateway validates the access token and scope. Lambda checks current membership, specimen, consent and geography. A Viewer may read a receipt. A Viewer upload returns 403 before storage. A Lab Operator with the required grant may submit the agreed synthetic fixture.
3. **Write the bytes.** Use a private S3 key scoped to one run and well. Require a [conditional create](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html). Check exact size and digest. Compare measured object sizes with modeled Plate values separately.
4. **Record acceptance.** Commit the receipt and pending delivery event together in a [DynamoDB transaction](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transactions.html). The S3 write is separate. If the transaction fails, investigate the object before reusing or removing it.
5. **Request verification.** DynamoDB Streams delivers the new event to a relay. The relay sends the run and operation IDs through SQS. A lost send acknowledgement can leave the event pending after delivery.
6. **Verify the object.** A Lambda worker reads the matching pair and takes the object key from the receipt. It reads S3, checks length and SHA-256 and conditionally records the first verification time. A retry can arrive before the relay marks dispatch. Accept either pending or dispatched for that same operation. Preserve the first time on duplicates.
7. **Confirm completion.** Both users refresh the same receipt. An accepted upload may still be pending. Use the verified ledger event for completion and a matching worker log for the reported outcome.

## Choose the decision by its consequence

| Decision | Keep it with | Failure to test |
| --- | --- | --- |
| Can a response establish access? | A small response constructor and a closed table of allowed HTTP status and outcome pairs | An unexpected 2xx or malformed body leaves the result unconfirmed. A late error after sign-out cannot restore a session. |
| Which action is safe next? | A panel reducer that knows the last command, session and confirmed receipt | A competing upload returns 409. Discard the stale empty view and refresh. For 429, wait and recheck before a deliberate retry. |
| Did a lost response hide a write? | The original operation ID, run and bytes | Read the receipt after reauthentication. Retry only on an authorized empty read of the same run. Avoid an automatic second submission. |
| Which clock owns completion? | The worker and a shared ledger reader | Test just before, at and just after acceptance. Retry a clock that falls behind. Reject a stored inversion. |

A factory can construct a response. Its status alone cannot tell a person whether a previous write committed. Keep presentation text separate from transport validation and user decisions.

## Plan operations before adding writes

| Operator question | Evidence and action |
| --- | --- |
| Why did the Viewer receive a refusal? | Correlate a local request with an API Gateway request in a private diagnostic. Confirm the API policy decision. Aggregate 4xx counts include other causes. |
| Is delivery healthy? | Compare API errors and latency, stream lag, queue age, retry outcomes and dead letters. Use a second capacity view for concurrency, throttles and storage. An empty queue sample can miss a quick delivery. |
| What should page an operator? | Monitor overdue events and missing scheduled checks alongside delivery failures. Test notification delivery separately from alarm state. Keep identifiers in restricted logs and out of metric dimensions. |
| Can we safely request verification again? | Rehearse with a local clock and simulated delivery. Require the exact overdue operation, consistent ledger pair and matching bytes. Recheck immediately before sending. Only the worker writes completion. After an uncertain send, inspect again before retrying. |
| Can we restore a lost file? | Verification replay needs existing bytes. Before enabling bucket versioning, exercise a matched object and ledger restore, retention, noncurrent storage costs and cleanup. |

## Decide what to implement next

Keep the catalog and workspace contracts independent. A first extension could validate a single synthetic file against a local adapter. Add cloud writes only after testing authorization, conditional creation, reconciliation and cleanup in an isolated account. Add shared hosting when there is an owner for revocation, HTTPS sessions, audit retention and on-call response.

[Configure storage](aws-plate-storage.md) · [Database choices](database-choices.md) · [Documentation](README.md)
