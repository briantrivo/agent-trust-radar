// Agent Trust Radar — browser runtime for the Open Agentic Web MVP profile.
// Pure ES module: runs in any modern browser and under Node for tests.
// No build step, no dependencies.

export const DEFAULT_LIMITS = {
  max_agent_invocations: 12,
  max_composition_depth: 3,
  max_remote_calls: 6,
  max_elapsed_ms: 30000,
};

// ---------------------------------------------------------------------------
// Validation (spec §3.1: reject malformed networks before any model call)
// ---------------------------------------------------------------------------

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function validateNetwork(network) {
  const errors = [];
  const warnings = [];
  if (!isPlainObject(network)) {
    return { valid: false, errors: ["network definition is not a JSON object"], warnings };
  }
  const metadata = network.metadata;
  if (!isPlainObject(metadata)) {
    errors.push("metadata is missing");
  } else if (!metadata.description || typeof metadata.description !== "string") {
    errors.push("metadata.description is missing");
  }
  const tools = network.tools;
  if (!Array.isArray(tools) || tools.length === 0) {
    errors.push("tools must be a non-empty array of agent definitions");
    return { valid: false, errors, warnings };
  }
  const names = new Set();
  for (const agent of tools) {
    if (!isPlainObject(agent) || typeof agent.name !== "string" || !agent.name) {
      errors.push("an agent entry is missing its name");
      continue;
    }
    if (names.has(agent.name)) errors.push(`duplicate agent name: ${agent.name}`);
    names.add(agent.name);
    if (!isPlainObject(agent.function) || typeof agent.function.description !== "string" || !agent.function.description) {
      errors.push(`agent ${agent.name}: function.description is missing`);
    }
    if (agent.tools !== undefined && !Array.isArray(agent.tools)) {
      errors.push(`agent ${agent.name}: tools must be an array`);
    }
    if (agent.function && agent.function.parameters !== undefined && !isPlainObject(agent.function.parameters)) {
      errors.push(`agent ${agent.name}: function.parameters must be a JSON Schema object`);
    }
  }
  const front = metadata && metadata.front_agent;
  if (front !== undefined && !names.has(front)) {
    errors.push(`front agent "${front}" is not defined in tools`);
  }
  if (front === undefined) {
    warnings.push("metadata.front_agent not declared; first agent is treated as the entry point");
  }
  // Reference resolution: string refs must name a defined agent or be a URL.
  for (const agent of tools) {
    if (!isPlainObject(agent) || !Array.isArray(agent.tools)) continue;
    for (const ref of agent.tools) {
      if (typeof ref === "string") {
        if (!names.has(ref) && !/^https?:\/\//.test(ref)) {
          errors.push(`agent ${agent.name}: reference "${ref}" does not resolve to a defined agent or URL`);
        }
      } else if (isPlainObject(ref)) {
        if (typeof ref.url !== "string" || !ref.url) {
          errors.push(`agent ${agent.name}: MCP descriptor is missing its url`);
        }
        if (ref.tools !== undefined && !Array.isArray(ref.tools)) {
          errors.push(`agent ${agent.name}: MCP descriptor tools must be an array`);
        }
      } else {
        errors.push(`agent ${agent.name}: tool reference has an unsupported shape`);
      }
    }
  }
  if (!metadata || !isPlainObject(metadata.private_context)) {
    warnings.push("no private-context (sly_data) rules declared; spec expects deny-by-default to be explicit");
  }
  if (!metadata || !isPlainObject(metadata.execution_limits)) {
    warnings.push("no execution limits declared in metadata");
  }
  return { valid: errors.length === 0, errors, warnings };
}

export function frontAgentOf(network) {
  const declared = network && network.metadata && network.metadata.front_agent;
  const tools = (network && network.tools) || [];
  return tools.find((a) => a.name === declared) || tools[0] || null;
}

// ---------------------------------------------------------------------------
// Trust scoring — transparent points, every point backed by evidence.
// Adapted from the Opportunity Radar scoring pattern (points + flags).
// ---------------------------------------------------------------------------

export function scoreTrust(network, manifest = null) {
  const evidence = [];
  const flags = [];
  let score = 0;
  const add = (points, label, detail) => {
    score += points;
    evidence.push({ points, label, detail });
  };

  const validation = validateNetwork(network);
  if (validation.valid) {
    add(30, "spec-conformance", "network validates against the MVP profile (unique agents, resolvable refs, front agent)");
  } else {
    flags.push(`invalid network: ${validation.errors[0]}`);
    evidence.push({ points: 0, label: "spec-conformance", detail: `${validation.errors.length} validation error(s)` });
  }

  const metadata = (network && network.metadata) || {};
  if (metadata.description) add(8, "identity", "network description published");
  if (metadata.front_agent) add(7, "identity", `front agent declared: ${metadata.front_agent}`);

  const tools = (network && network.tools) || [];
  const withSchemas = tools.filter((a) => a.function && isPlainObject(a.function.parameters));
  if (tools.length > 0) {
    const pts = Math.round((withSchemas.length / tools.length) * 15);
    add(pts, "invocation-schemas", `${withSchemas.length}/${tools.length} agents declare JSON Schema inputs`);
  }

  const pc = metadata.private_context;
  if (isPlainObject(pc) && pc.default === "deny") {
    add(15, "private-context", "private context is deny-by-default across site boundaries");
  } else if (isPlainObject(pc)) {
    add(5, "private-context", "private-context rules declared but default is not deny");
    flags.push("private context is not deny-by-default");
  } else {
    flags.push("no private-context rules declared");
  }

  if (isPlainObject(metadata.execution_limits)) {
    add(10, "execution-limits", "finite execution limits declared in metadata");
  } else {
    flags.push("no execution limits declared");
  }

  let mcpTotal = 0;
  let mcpRestricted = 0;
  for (const agent of tools) {
    for (const ref of agent.tools || []) {
      if (isPlainObject(ref) && typeof ref.url === "string") {
        mcpTotal += 1;
        if (Array.isArray(ref.tools) && ref.tools.length > 0) mcpRestricted += 1;
      }
    }
  }
  if (mcpTotal === 0) {
    add(10, "mcp-restrictions", "no external MCP services referenced");
  } else {
    add(Math.round((mcpRestricted / mcpTotal) * 10), "mcp-restrictions",
      `${mcpRestricted}/${mcpTotal} MCP descriptors restrict the exposed tool names`);
    if (mcpRestricted < mcpTotal) flags.push("some MCP descriptors expose unrestricted tools");
  }

  if (manifest && isPlainObject(manifest.peer_policy)) {
    add(5, "peer-policy", "manifest declares a peer policy");
  } else if (manifest) {
    flags.push("manifest has no peer policy");
  }

  const level = score >= 80 ? "high" : score >= 55 ? "medium" : score >= 30 ? "low" : "critical";
  return { score, level, evidence, flags, validation };
}

// ---------------------------------------------------------------------------
// MCP-style local tool registry (spec §3.1: MCP is the baseline tool iface)
// ---------------------------------------------------------------------------

function checkArgs(schema, args) {
  const problems = [];
  if (!isPlainObject(schema)) return problems;
  const required = schema.required || [];
  for (const field of required) {
    if (args[field] === undefined || args[field] === null) problems.push(`missing required argument: ${field}`);
  }
  const props = schema.properties || {};
  for (const [field, spec] of Object.entries(props)) {
    if (args[field] === undefined || !spec.type) continue;
    const actual = Array.isArray(args[field]) ? "array" : typeof args[field];
    if (actual !== spec.type) problems.push(`argument ${field} must be ${spec.type}, got ${actual}`);
  }
  return problems;
}

export class ToolRegistry {
  constructor() {
    this.tools = new Map();
  }
  register({ name, description, inputSchema, handler }) {
    this.tools.set(name, { name, description, inputSchema, handler });
  }
  list() {
    return [...this.tools.values()].map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  }
  async call(name, args = {}) {
    const tool = this.tools.get(name);
    if (!tool) throw new Error(`unknown tool: ${name}`);
    const problems = checkArgs(tool.inputSchema, args);
    if (problems.length) throw new Error(`invalid arguments for ${name}: ${problems.join("; ")}`);
    return tool.handler(args);
  }
}

// ---------------------------------------------------------------------------
// Routers: deterministic local mock by default; BYOK OpenAI-compatible opt-in
// ---------------------------------------------------------------------------

export class MockRouter {
  // Rule-based intent routing so the demo works with zero keys and zero cost.
  async route(message) {
    const text = String(message || "").toLowerCase();
    if (/(run|execute|ask|talk to|use)\b/.test(text) && /(peer|agent|site|network)/.test(text)) return "peer_runner";
    if (/(trust|score|safe|risk)/.test(text)) return "trust_scorer";
    if (/(valid|check|conform|spec)/.test(text)) return "validator";
    if (/(find|discover|fetch|load|manifest)/.test(text)) return "discovery";
    return "radar";
  }
  async complete(systemPrompt, userText) {
    return `[local mock router] ${userText}`;
  }
}

export class ByokRouter {
  constructor({ endpoint, apiKey, model }) {
    this.endpoint = endpoint.replace(/\/$/, "");
    this.apiKey = apiKey;
    this.model = model || "gpt-4o-mini";
    this.fallback = new MockRouter();
  }
  async route(message) {
    return this.fallback.route(message);
  }
  async complete(systemPrompt, userText) {
    const res = await fetch(`${this.endpoint}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userText },
        ],
      }),
    });
    if (!res.ok) throw new Error(`router request failed (${res.status})`);
    const data = await res.json();
    return data.choices?.[0]?.message?.content ?? "";
  }
}

// ---------------------------------------------------------------------------
// Agent loop with bounded execution (spec §3.1)
// ---------------------------------------------------------------------------

export class AgentRuntime {
  constructor(network, { router = new MockRouter(), limits = DEFAULT_LIMITS, fetchImpl = (...args) => fetch(...args) } = {}) {
    const validation = validateNetwork(network);
    if (!validation.valid) {
      throw new Error(`refusing to run an invalid network: ${validation.errors.join("; ")}`);
    }
    this.network = network;
    this.router = router;
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    this.fetchImpl = fetchImpl;
    this.invocations = 0;
    this.remoteCalls = 0;
    this.startedAt = Date.now();
    this.registry = new ToolRegistry();
    this._registerTools();
  }

  _registerTools() {
    this.registry.register({
      name: "validate_network",
      description: "Validate a network definition against the MVP spec.",
      inputSchema: { type: "object", properties: { network: { type: "object" } }, required: ["network"] },
      handler: async ({ network }) => validateNetwork(network),
    });
    this.registry.register({
      name: "score_trust",
      description: "Transparent 0-100 trust score with per-point evidence.",
      inputSchema: { type: "object", properties: { network: { type: "object" }, manifest: { type: "object" } }, required: ["network"] },
      handler: async ({ network, manifest }) => scoreTrust(network, manifest ?? null),
    });
    this.registry.register({
      name: "fetch_manifest",
      description: "Fetch a peer agent-manifest.json (CORS-enabled HTTPS).",
      inputSchema: { type: "object", properties: { manifest_url: { type: "string" } }, required: ["manifest_url"] },
      handler: async ({ manifest_url }) => this._fetchJson(manifest_url),
    });
    this.registry.register({
      name: "fetch_network",
      description: "Fetch a resolved network definition JSON.",
      inputSchema: { type: "object", properties: { network_url: { type: "string" } }, required: ["network_url"] },
      handler: async ({ network_url }) => this._fetchJson(network_url),
    });
  }

  async _fetchJson(url) {
    this.remoteCalls += 1;
    if (this.remoteCalls > this.limits.max_remote_calls) throw new Error("remote call limit exceeded");
    const res = await this.fetchImpl(url);
    if (!res.ok) throw new Error(`fetch failed (${res.status}) for ${url}`);
    return res.json();
  }

  _checkBudget() {
    if (this.invocations > this.limits.max_agent_invocations) throw new Error("agent invocation limit exceeded");
    if (Date.now() - this.startedAt > this.limits.max_elapsed_ms) throw new Error("execution time limit exceeded");
  }

  async discoverPeer(manifestUrl) {
    const manifest = await this.registry.call("fetch_manifest", { manifest_url: manifestUrl });
    const entry = (manifest.networks || [])[0];
    if (!entry || !entry.network_url) throw new Error("manifest lists no network_url");
    const networkUrl = new URL(entry.network_url, manifestUrl).toString();
    const network = await this.registry.call("fetch_network", { network_url: networkUrl });
    const validation = await this.registry.call("validate_network", { network });
    const trust = await this.registry.call("score_trust", { network, manifest });
    return { manifest, network, networkUrl, validation, trust };
  }

  async runPeerFrontAgent(peer, message, { consent } = {}) {
    if (!peer.validation.valid) throw new Error("refusing to run an invalid peer network");
    if (typeof consent !== "function" || !(await consent(peer))) {
      throw new Error("peer execution requires explicit user consent");
    }
    const front = frontAgentOf(peer.network);
    this.invocations += 1;
    this._checkBudget();
    const reply = await this.router.complete(
      front.instructions || front.function.description,
      `User message for peer front agent "${front.name}": ${message}`
    );
    return { agent: front.name, reply, trust: peer.trust };
  }

  async ask(message, { peerManifestUrl = null, consent = null } = {}) {
    this.invocations += 1;
    this._checkBudget();
    const route = await this.router.route(message);
    if (route === "discovery" || route === "validator" || route === "trust_scorer" || route === "peer_runner") {
      if (!peerManifestUrl) {
        return { agent: "radar", reply: "Give me a peer agent-manifest.json URL and I will discover, validate, and score it before anything runs." };
      }
      const peer = await this.discoverPeer(peerManifestUrl);
      if (route === "peer_runner") {
        const result = await this.runPeerFrontAgent(peer, message, { consent });
        return { agent: "peer_runner", reply: result.reply, peer };
      }
      const summary = peer.validation.valid
        ? `Peer network is valid. Trust score ${peer.trust.score}/100 (${peer.trust.level}). ` +
          peer.trust.evidence.map((e) => `+${e.points} ${e.label}: ${e.detail}`).join("; ") +
          (peer.trust.flags.length ? ` Flags: ${peer.trust.flags.join("; ")}.` : " No flags.")
        : `Peer network is INVALID: ${peer.validation.errors.join("; ")}`;
      return { agent: route, reply: summary, peer };
    }
    return {
      agent: "radar",
      reply: "I can discover a peer agent site, validate it against the Open Agentic Web spec, score its trust with evidence, and — with your consent — run its front agent here in your browser. Try: \"check trust for <manifest URL>\".",
    };
  }
}
