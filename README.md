# Krafthaus

Krafthaus is decision infrastructure for work that needs an accountable call before execution.

The Colosseum Frontier submission is **Krafthaus + Decide: Solana Execution Gates**: a browser demo that turns a proposed Solana agent, DAO, or treasury action into a deterministic decision packet before value moves onchain.

## Frontier Demo

- Live demo: https://www.krafthaus.app/solana/demo
- Packet schema: https://www.krafthaus.app/solana/packet-schema.json
- Krafthaus thesis: https://www.krafthaus.app/decision-packets.pdf

The demo gates a Solana treasury payout. It produces:

- an `APPROVE`, `DEFER`, or `BLOCK` verdict
- policy-check reasons
- a deterministic SHA-256 packet hash
- copyable JSON for judge or executor review
- an optional Solana devnet Memo anchor through Phantom

## Why It Exists

Solana is fast enough for agents, apps, and DAOs to execute directly. That creates a control problem: what sits between "the system recommends this" and "a wallet signs an irreversible transaction?"

Krafthaus creates that pre-execution gate. Decide returns the deterministic verdict. The chain can carry the compact proof; Krafthaus preserves the richer decision evidence.

## Primitive

The product primitive is the decision packet:

```ts
const packet = await createDecisionPacket(action, policy);
if (packet.verdict !== "APPROVE") throw new Error("Execution gated");
await sendWithMemo(packet.packet_hash_sha256);
```

The moat is not the first Memo anchor. The moat is the packet layer before execution: every agent, DAO, wallet, or app action can be forced through the same artifact of policy checks, evidence, verdict, hash, and audit trail.

Over time, those packets become calibration data for which actions were approved, deferred, blocked, reversed, or disputed.

## Demo Flow

1. Open https://www.krafthaus.app/solana/demo
2. Change the action, amount, risk, evidence quality, or policy checks.
3. Use the `Approve`, `Defer`, and `Block` presets to see deterministic outcomes.
4. Review the generated packet JSON and packet hash.
5. Optionally connect Phantom on devnet and anchor the hash with a Memo transaction.

## Files

- `solana/index.html` - Solana execution-gate page
- `solana/solana-demo.mjs` - deterministic packet, verdict, copy, and Phantom Memo flow
- `solana/solana.css` - demo styling
- `solana/packet-schema.json` - public JSON schema for the packet artifact
- `docs/colosseum-frontier-launch-pack.md` - submission copy, demo script, and positioning

## Local Check

```bash
node --check solana/solana-demo.mjs
npm test
```

The production smoke check is handled by GitHub Actions after pushes to `main`.
