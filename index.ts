import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Key } from "@earendil-works/pi-tui";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// ── Permission-system runtime API (mirrored, read via the process-global slot) ──

/**
 * Same Symbol.for keys the permission system publishes its services under.
 *
 * v27+ publishes per-node services into a session-keyed map on globalThis
 * (`@gotgenes/pi-permission-system:session-services`); the process-root slot
 * (`@gotgenes/pi-permission-system:service`) was removed in v29 (migration
 * 0796-remove-process-root-slot.md) but is kept as a fallback for older
 * installs.
 */
const SESSION_SERVICES_KEY = Symbol.for(
	"@gotgenes/pi-permission-system:session-services",
);
const ROOT_SERVICE_KEY = Symbol.for("@gotgenes/pi-permission-system:service");

type Verdict =
	| { kind: "allow" }
	| { kind: "deny"; reason?: string }
	| { kind: "defer" };

interface PermissionSystemApi {
	registerAuthorizer(
		name: string,
		authorize: (
			details: unknown,
			query: unknown,
			log: unknown,
		) => Promise<Verdict>,
	): () => void;
}

function getApi(sessionId: string | null): PermissionSystemApi | null {
	// v27+: session-keyed service map (ADR 0012) — resolve this node's service.
	const store = globalThis as Record<symbol, unknown>;
	const services = store[SESSION_SERVICES_KEY];
	if (services instanceof Map && sessionId) {
		const api = services.get(sessionId) as PermissionSystemApi | undefined;
		if (typeof api?.registerAuthorizer === "function") return api;
	}
	// ≤v27 fallback: deprecated process-root slot.
	const root = store[ROOT_SERVICE_KEY] as PermissionSystemApi | undefined;
	return typeof root?.registerAuthorizer === "function" ? root : null;
}

// ── Constants ──

const AUTHORIZER_NAME = "yolo-session";
const CUSTOM_TYPE = "yolo-session-state";
const STATUS_KEY = "yolo-session-toggle";
const EPHEMERAL_KEY = "__ephemeral__";
const FLAG_NAME = "yolo";

// ── Config ──
// `<agent dir>/extensions/pi-permission-yolo-toggle/config.json`, where the
// agent dir is PI_CODING_AGENT_DIR or ~/.pi/agent. A missing file uses the
// defaults below. A file that cannot be used (invalid JSON, not an object, or
// a value of the wrong type) falls back to every default and the problem is
// reported once on session_start.

interface ToggleConfig {
	defaultEnabled: boolean;
	statusOn: string;
	statusOff: string;
}

const DEFAULT_CONFIG: ToggleConfig = {
	defaultEnabled: true,
	statusOn: "yolo",
	statusOff: "",
};

const FALLBACK = { config: DEFAULT_CONFIG, problem: null };

let config: ToggleConfig = DEFAULT_CONFIG;
let configProblem: string | null = null;

function configPath(): string {
	const agentDir =
		process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
	return join(
		agentDir,
		"extensions",
		"pi-permission-yolo-toggle",
		"config.json",
	);
}

function loadConfig(): { config: ToggleConfig; problem: string | null } {
	const path = configPath();
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch {
		return FALLBACK;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		return {
			config: DEFAULT_CONFIG,
			problem: `${path} is not valid JSON (${reason}), using defaults`,
		};
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
		return { config: DEFAULT_CONFIG, problem: `${path} must be a JSON object, using defaults` };
	}
	const { defaultEnabled, statusOn, statusOff } = parsed as Record<string, unknown>;
	const optional = (value: unknown, type: "boolean" | "string"): boolean =>
		value === undefined || typeof value === type;
	if (!optional(defaultEnabled, "boolean") || !optional(statusOn, "string") || !optional(statusOff, "string")) {
		return {
			config: DEFAULT_CONFIG,
			problem: `${path}: defaultEnabled must be a boolean and statusOn/statusOff must be strings, using defaults`,
		};
	}
	return {
		config: {
			defaultEnabled: (defaultEnabled as boolean | undefined) ?? DEFAULT_CONFIG.defaultEnabled,
			statusOn: (statusOn as string | undefined) ?? DEFAULT_CONFIG.statusOn,
			statusOff: (statusOff as string | undefined) ?? DEFAULT_CONFIG.statusOff,
		},
		problem: null,
	};
}

// ── Session-scoped state ──
// Keyed by session file path; survives /new and /resume within the same process.
const _state = new Map<string, boolean>();

// Latest authorizer disposer — re-registration on permissions:ready must
// release the previous link first (registerAuthorizer throws on a duplicate).
let _disposer: (() => void) | null = null;

// ── Authorizer link ──
// When session yolo is ON, every ask resolves to allow (auto-approved, like
// yolo mode); when OFF we `defer`, handing the ask back to the normal
// permission flow (prompt). The bounded-delegation envelope still caps our
// allow on the path/external_directory surfaces to defer, so asks on those
// surfaces always prompt.
function registerAuthorizer(api: PermissionSystemApi): void {
	_disposer?.();
	const disposer = api.registerAuthorizer(
		AUTHORIZER_NAME,
		async (_details, _query, _log) => {
			const enabled = isYoloEnabledForCurrentContext() ?? false;
			return enabled ? { kind: "allow" } : { kind: "defer" };
		},
	);
	_disposer = disposer;
}

// ── Toggle plumbing ──

function sessionKey(ctx: {
	sessionManager: { getSessionFile(): string | null | undefined };
}): string {
	return ctx.sessionManager.getSessionFile() ?? EPHEMERAL_KEY;
}

/** Whether the current session's yolo state is on. */
function isYoloEnabledForCurrentContext(): boolean | undefined {
	return _state.get(currentKey) ?? undefined;
}

let currentKey = EPHEMERAL_KEY;

// An empty status string clears the status instead of showing it.
function showStatus(
	ctx: { ui: { setStatus: (key: string, text: string | undefined) => void } },
	enabled: boolean,
): void {
	const text = enabled ? config.statusOn : config.statusOff;
	ctx.ui.setStatus(STATUS_KEY, text === "" ? undefined : text);
}

/**
 * Read the latest persisted yolo state from custom session entries.
 * Returns `undefined` when no state has been persisted for this session.
 */
function readPersistedState(
	entries: ReadonlyArray<{
		readonly type: string;
		readonly customType?: string;
		readonly data?: unknown;
	}>,
): boolean | undefined {
	let state: boolean | undefined;
	for (const e of entries) {
		if (
			e.type === "custom" &&
			e.customType === CUSTOM_TYPE &&
			e.data !== null &&
			typeof e.data === "object"
		) {
			const d = e.data as Record<string, unknown>;
			if (typeof d.enabled === "boolean") {
				state = d.enabled;
			}
		}
	}
	return state;
}

/**
 * Apply the `--yolo` CLI flag: when passed, force-enable yolo for every
 * session started in this process (initial session, /new, /resume). Launching
 * with the flag means "this whole pi run runs yolo", so it wins over any
 * persisted per-session state that says otherwise.
 */
function applyFlag(
	pi: ExtensionAPI,
	ctx: {
		ui: {
			setStatus: (key: string, text: string | undefined) => void;
			notify: (msg: string, level: "info" | "warning" | "error") => void;
		};
		sessionManager: { getSessionFile(): string | null | undefined };
	},
): void {
	if (!pi.getFlag(FLAG_NAME)) return;
	const key = sessionKey(ctx);
	if (_state.get(key) === true) return; // already on — nothing to do
	_state.set(key, true);
	pi.appendEntry(CUSTOM_TYPE, { enabled: true });
	ctx.ui.notify("YOLO mode enabled via --yolo flag", "info");
	showStatus(ctx, true);
}

/**
 * Restore yolo state for the current session.
 * Priority: in-memory map > persisted session entries > config `defaultEnabled`.
 */
function restore(
	pi: ExtensionAPI,
	ctx: {
		ui: { setStatus: (key: string, text: string | undefined) => void };
		sessionManager: {
			getSessionFile(): string | null | undefined;
			getEntries(): readonly unknown[];
		};
	},
): void {
	const key = sessionKey(ctx);
	currentKey = key;

	// 1. In-memory map — survives /new and /resume within the process
	if (_state.has(key)) {
		showStatus(ctx, _state.get(key)!);
		return;
	}

	// 2. Persisted custom entries in the session — survives process restart
	const persisted = readPersistedState(
		ctx.sessionManager.getEntries() as ReadonlyArray<{
			readonly type: string;
			readonly customType?: string;
			readonly data?: unknown;
		}>,
	);
	const enabled = persisted ?? config.defaultEnabled;

	_state.set(key, enabled);
	showStatus(ctx, enabled);
}

function toggle(
	pi: ExtensionAPI,
	ctx: {
		ui: {
			setStatus: (key: string, text: string | undefined) => void;
			notify: (msg: string, level: "info" | "warning" | "error") => void;
		};
		sessionManager: { getSessionFile(): string | null | undefined };
	},
): void {
	const key = sessionKey(ctx);
	const current = _state.get(key) ?? false;
	const next = !current;

	// Persist in session entries (survives process restart)
	pi.appendEntry(CUSTOM_TYPE, { enabled: next });

	// Update in-memory map (survives /new and /resume within the process)
	_state.set(key, next);

	ctx.ui.notify(
		`YOLO mode ${next ? "enabled" : "disabled"} for this session`,
		"info",
	);
	showStatus(ctx, next);
}

// ── Extension entry point ──

export default function (pi: ExtensionAPI): void {
	const loaded = loadConfig();
	config = loaded.config;
	configProblem = loaded.problem;

	// CLI flag: `pi --yolo` starts the session with yolo enabled.
	pi.registerFlag(FLAG_NAME, {
		description:
			"Start with YOLO mode enabled (auto-approve all permission asks)",
		type: "boolean",
		default: false,
	});

	// Register the authorizer once the permission system has published its
	// service. `permissions:ready` is emitted on the pi.events broadcast bus
	// (not pi.on) at session_start after publishing, and again after a
	// permission-system reload, so registering there keeps the link alive
	// across /reload (disposer released first to avoid a duplicate).
	const register = (sessionId: string | null): void => {
		const api = getApi(sessionId);
		if (!api) return;
		registerAuthorizer(api);
	};

	// Ready may repeat (session_start + first before_agent_start), so
	// registration must be idempotent — the disposer handles that (a duplicate
	// registerAuthorizer call throws). The payload carries the node's session
	// id, the key for the service locator.
	pi.events.on("permissions:ready", (evt) => {
		void register((evt as { sessionId?: string | null }).sessionId ?? null);
	});

	// session_start also carries the session id via the session manager; keep
	// it as a redundant registration site (works regardless of load order).
	pi.on("session_start", async (_event, ctx) => {
		register(ctx.sessionManager.getSessionId());
		restore(pi, ctx);
		applyFlag(pi, ctx);
		if (configProblem) {
			ctx.ui.notify(configProblem, "warning");
			configProblem = null;
		}
	});

	// Shortcut: Ctrl+Alt+Y
	pi.registerShortcut(Key.ctrlAlt("y"), {
		description: "Toggle YOLO mode for this session",
		handler: async (ctx) => {
			toggle(pi, ctx);
		},
	});

	// Fallback command: /yolo
	pi.registerCommand("yolo", {
		description:
			"Toggle YOLO mode for this session (auto-approve all permission asks)",
		handler: async (_args, ctx) => {
			toggle(pi, ctx);
		},
	});
}
