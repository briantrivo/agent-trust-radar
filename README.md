# Agent Trust Radar

**Discover, verify, and run open agent networks in your browser — with a transparent trust score before anything executes.**

Agent Trust Radar is an open agentic website built for the [Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/). It follows the [Worldwide Agentic Web MVP Specification](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md) (Profile 0.3): a public `agent-manifest.json`, a resolved data-only network definition in the Neuro SAN data model (`network.json`), and a JavaScript runtime that executes the agent graph entirely in the visitor's browser.

## The problem

The agentic web only works if agents can find each other — and trust each other. Today, loading another site's agent network means trusting it blind: you cannot tell whether its graph is well-formed, whether it leaks private context, whether its MCP tools are unrestricted, or whether it will run forever. Agent Trust Radar is the missing "check before you run" layer: point it at any peer site's manifest, and it validates the published network against the spec, scores trust transparently (every point backed by evidence), and only then — with your explicit consent — runs the peer's front agent locally in your browser.

## How it works

1. **Discover** — fetches the peer's `agent-manifest.json` and the resolved network definition it points to (CORS-enabled HTTPS, relative URLs resolved).
2. **Validate** — rejects malformed networks before any model call: duplicate agent names, unresolvable references, missing front agent, malformed MCP descriptors, non-schema invocation inputs.
3. **Score trust (0–100)** — transparent points, adapted from the Opportunity Radar scoring pattern:
   - Spec conformance: 30
   - Identity (description + declared front agent): 15
   - Invocation schemas (share of agents declaring JSON Schema inputs): 15
   - Private context deny-by-default: 15
   - Declared execution limits: 10
   - MCP descriptors that restrict exposed tool names: 10
   - Manifest peer policy: 5
   Missing declarations score zero and are listed as flags — never assumed.
4. **Run with consent** — the peer's front agent executes locally in the caller's browser under finite limits (invocations, depth, remote calls, elapsed time). The peer never receives the user's router credential or private context.

## Architecture

```
site/
  index.html            UI: chat with the radar agent, trust report, BYOK config
  runtime.js            ES-module runtime (no build step, no dependencies)
    validateNetwork()   MVP-spec validation, named errors
    scoreTrust()        transparent 0-100 trust score + evidence + flags
    ToolRegistry        MCP-style local tools with JSON Schema arg checks
    MockRouter          deterministic local router (zero keys, zero cost)
    ByokRouter          optional OpenAI-compatible BYOK router
    AgentRuntime        bounded agent loop, peer discovery, consent-gated runs
  agent-manifest.json   this site's published manifest (peer policy + limits)
  network.json          resolved network: radar → discovery / validator /
                        trust_scorer / peer_runner
  fixtures/             a well-behaved demo peer (manifest + network)
tests/
  run-tests.mjs         10 Node tests (validation, scoring, consent, limits)
  demo-run.mjs          end-to-end demo transcript generator
```

The runtime is itself a reusable building block: `validateNetwork` and `scoreTrust` are pure functions any agentic site can import to vet peers before linking to them.

## Run it

Any static host works (the site is plain HTML/JS/JSON):

```bash
cd site && python3 -m http.server 8000
# open http://localhost:8000
```

Tests (Node ≥ 18):

```bash
node tests/run-tests.mjs
node tests/demo-run.mjs
```

## Model routing

Default is a deterministic local mock router, so the full discover → validate → score → consent → run flow works with no API key and no cost. The UI also offers BYOK: bring your own OpenAI-compatible endpoint and key; the key stays in your tab and is never shared with peer networks, per the spec's trust boundary.

## Spec conformance notes

- Portable network: data-only JSON in the Neuro SAN model (`metadata` + `tools[]` with `function.description`, `instructions`, `tools` refs, MCP descriptors with restricted tool lists).
- Browser execution: all orchestration, validation, and tool dispatch in JavaScript.
- Web publication: manifest + resolved network + peer policy + execution limits, fetchable cross-origin.
- Trust boundary: consent before peer execution, private context deny-by-default, finite execution limits, fail-closed on invalid networks.

## License

MIT. Built by Tri Vo (briantrivo) for the Open Agentic Web Challenge.
