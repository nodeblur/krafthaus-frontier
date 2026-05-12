# Colosseum Frontier Launch Pack

## Project

**Krafthaus + Decide: Solana Execution Gates**

One-line: deterministic decision gates for Solana agents, DAOs, and treasury workflows before value moves onchain.

Public demo: https://www.krafthaus.app/solana/demo

Core stack:

- Krafthaus: operator-facing decision packet, rationale, memo, and audit trail.
- Decide: deterministic verdict runtime and MCP/API notary layer.
- Solana demo: packet hash anchored to devnet through the SPL Memo program.

## Submission Fields

Recommended track:

- Infrastructure

Secondary tracks if multiple are allowed:

- AI
- DAOs

Recommended categories:

- Developer Infrastructure
- AI Platforms / Agents
- Governance & DAOs

Secondary categories if the form allows more:

- RegTech & Compliance
- Security Tools
- Data & Analytics

Project tagline:

Deterministic execution gates for Solana agents, DAOs, and treasury workflows before value moves onchain.

Public URL:

https://www.krafthaus.app/solana/demo

Demo URL:

https://www.krafthaus.app/solana/demo#demo

Packet schema:

https://www.krafthaus.app/solana/packet-schema.json

Thesis PDF:

https://www.krafthaus.app/decision-packets.pdf

Pricing write-up:

https://x.com/jagcodes

## Submission Summary

Solana agents and DAOs need a trustworthy moment between "the model recommends this" and "the wallet signs this."

Krafthaus + Decide creates that execution gate. A proposed Solana action becomes a machine-readable decision packet with evidence, policy checks, confidence, a deterministic verdict, and an operator memo. The demo gates a treasury payout and lets the user anchor the packet hash to Solana devnet with Phantom via the Memo program.

The long-term version is a policy and audit layer for Solana apps where high-stakes actions need deterministic approval, deferral, or blocking before transaction construction.

## Short Submission Description

Krafthaus + Decide is an execution-gate layer for Solana agents, DAOs, and treasury workflows. Before an autonomous agent, DAO operator, or app moves value onchain, the action is converted into a deterministic decision packet: evidence, constraints, policy checks, verdict, packet hash, and optional Solana Memo anchor.

The demo gates a Solana treasury payout, returns APPROVE / DEFER / BLOCK, generates a copyable JSON artifact, and lets judges anchor the packet hash to devnet through Phantom.

## Long Submission Description

Solana is fast enough for agents and DAOs to execute directly, but speed creates a new control problem: what sits between "the system recommends this action" and "a wallet signs an irreversible transaction?"

Krafthaus + Decide creates that missing execution gate. Krafthaus turns a proposed action into a structured decision packet with the owner, action, amount, policy checks, evidence quality, execution risk, reasons, and operator memo. Decide produces a deterministic verdict: APPROVE, DEFER, or BLOCK. The packet is hashed with SHA-256, rendered as copyable JSON, and can be anchored to Solana devnet through the Memo program.

The Frontier demo shows this flow on a DAO treasury action. Judges can change the amount, risk, evidence quality, and policy checks, then see the verdict and packet hash update deterministically. They can also use scenario presets to test approve, defer, and block cases immediately.

The broader product is reusable infrastructure for Solana agents, wallets, DAOs, marketplaces, and apps that need a policy-bound moment before value moves. The chain can carry the compact hash; Krafthaus preserves the richer decision evidence.

## Demo Flow

1. Open https://www.krafthaus.app/solana/demo
2. Edit the treasury action, amount, risk, evidence quality, and policy checks.
3. Run the decision gate.
4. Review the generated packet JSON and SHA-256 packet hash.
5. Connect Phantom on devnet and anchor the packet hash with a Memo transaction.
6. Open the Solana Explorer link to verify the onchain memo.

## 90 Second Demo Video Script

1. Open on the hero.

"This is Krafthaus + Decide, an execution gate for Solana agents and DAOs. The idea is simple: before value moves onchain, the action should pass through a deterministic decision packet."

2. Scroll to the live packet builder.

"Here the demo is gating a DAO treasury payout. I can change the action, amount, risk level, evidence quality, and policy checks."

3. Click Approve, Defer, and Block presets.

"The same form can produce APPROVE, DEFER, or BLOCK. This is not just a UI state. It changes the underlying machine-readable packet."

4. Point to verdict, confidence, reasons, hash, and memo payload.

"The output is a verdict, confidence, reasons, a SHA-256 packet hash, and a Solana Memo payload."

5. Scroll to JSON.

"The packet is copyable JSON, so another executor, wallet, agent, or DAO workflow can inspect the same artifact."

6. Click Anchor on devnet if Phantom is ready.

"If Phantom is connected on devnet, the packet hash can be anchored through the Solana Memo program. The chain stores the compact proof while Krafthaus keeps the richer decision evidence."

7. Close on developer primitive section.

"The long-term primitive is a policy-bound gate that any Solana executor can require before an irreversible transaction."

## Judging Hooks

Functionality:

- Live browser demo with deterministic verdict generation.
- Scenario presets show APPROVE, DEFER, and BLOCK.
- Generates packet JSON and stable SHA-256 packet hash.
- Optional Phantom devnet Memo transaction anchors the hash.

Impact:

- Solves a real control gap for autonomous agents, DAO treasuries, and operator workflows.
- Creates a compact onchain proof connected to richer offchain evidence.

Novelty:

- Treats pre-execution judgment as a reusable packet primitive, not a chatbot or dashboard.
- Bridges agent/DAO decisions with Solana execution using a minimal hash anchor.

Composability:

- JSON packet can be consumed by agents, wallets, multisigs, DAO tooling, marketplaces, and support workflows.
- Public packet schema: https://www.krafthaus.app/solana/packet-schema.json
- Hash can be referenced in Solana Memo, logs, governance proposals, or downstream dispute records.

Business:

- Krafthaus already has a broader decision-packet thesis and pricing/write-up assets.
- Solana execution gates are a wedge into agent safety, DAO operations, and high-stakes app workflows.

## Founder / Team Context

Optional line for submission:

The founder is an ex-CMO of the Solana project Xitadel and a Solana Incubator alum, with context across Solana go-to-market, crypto-native communities, and product infrastructure.

## Why Solana

- Agents need fast, cheap execution, but also deterministic pre-execution policy boundaries.
- DAO treasury actions need compact onchain references to richer offchain decision evidence.
- Solana Memo gives a simple first anchor; future versions can attach packet hashes to program instructions, governance proposals, multisig flows, and agent wallets.

## Prize Positioning

Best target:

- Standout Team award: the project is live, legible, useful, and clearly Solana-adjacent.

Possible:

- Public Goods award, if the packet format and execution-gate framing are emphasized as reusable infrastructure.

Long shot but credible:

- Grand Champion, if judges strongly buy the agent/DAO execution-control thesis.

Highest strategic upside:

- Colosseum Accelerator consideration, especially because the project has a broader thesis, live demo, and founder-market fit in Solana.

## Twitter Post

Been sitting on this stack too long, so here it is publicly:

Krafthaus + Decide now has a Solana execution gate demo.

It turns a proposed DAO/agent action into a deterministic decision packet, gives an approve/defer/block verdict, and can anchor the packet hash on Solana devnet.

Demo: https://www.krafthaus.app/solana/demo

Built for the Colosseum Frontier deadline. Feedback very welcome.

## Shorter Twitter Post

Launched a Solana-facing demo for Krafthaus + Decide.

Before an agent or DAO moves value onchain, it creates a decision packet, gets a deterministic verdict, and can anchor the packet hash to Solana devnet.

https://www.krafthaus.app/solana/demo

## Thread

1. I built Krafthaus + Decide as decision infrastructure: one layer for deterministic verdicts, one layer for operator-ready decision packets.

2. The Solana angle is simple: before an agent, DAO, treasury, or marketplace workflow signs something irreversible, it should pass through a decision gate.

3. The demo gates a treasury payout. It produces a JSON packet, a SHA-256 hash, an approve/defer/block verdict, and a Memo payload.

4. If you connect Phantom, the packet hash can be anchored on Solana devnet. The chain keeps the compact proof; Krafthaus keeps the richer evidence and memo.

5. This is early, but public now: https://www.krafthaus.app/solana/demo
