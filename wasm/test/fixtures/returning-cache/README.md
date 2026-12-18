# External returning package fixture

The tests install this private fixture into a temporary consumer. The lowerer owns its three operations, declarations, result variants and ABI. The JavaScript facade always throws. Only execution tests install the fixture's optional runtime. The fixture models one lookup per fresh invocation, with a single claim slot. The package owns all cache calls and limits. Pulse provides only the generic execution contract. This private test double is excluded from published packages.

Use the simple-insert spike as a separate benchmark control. It has no transaction claim and cannot demonstrate ownership across an origin fetch. The package retains the assigned handle while Pulse holds a one-use reference for its validated key. A matching take detaches the handle before dispatch. A mismatch keeps the handle available for the original owner or normal invocation cleanup.

Run `node wasm/test/provider/assert-fastly-returning-execution.cjs` from the repository root. With `PULSE_VICEROY_BIN` set, the same Wasm also runs against a local origin that resets the first fetch and holds the retry until two followers enter their handlers. This checks cancellation, recovery, shared fill and subsequent hits. Run the [failure and timing checks](../../../../docs/internal/cache-00/failure-proof.md) separately. Hosted qualification remains outstanding.

A fresh hit carries text, including the empty string. A miss carries a request-local obligation to fill or cancel. A bypass carries a reason and no obligation. An error carries a code and write outcome. Never retry an uncertain write blindly. No host handle crosses the package boundary.
