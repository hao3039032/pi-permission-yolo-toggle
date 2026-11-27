import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import extension from "../index.ts";

const STATUS_KEY = "yolo-session-toggle";

type Handler = (event: unknown, ctx: unknown) => unknown | Promise<void>;

let sessionCount = 0;

function harness(entries: unknown[] = []) {
	const statuses = new Map<string, string | undefined>();
	const notifications: string[] = [];
	const handlers = new Map<string, Handler[]>();
	const commands = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
	const pi = {
		registerFlag: () => {},
		registerShortcut: () => {},
		registerCommand: (name: string, def: { handler: (args: string, ctx: unknown) => Promise<void> }) => {
			commands.set(name, def.handler);
		},
		getFlag: () => false,
		appendEntry: (customType: string, data: unknown) => {
			entries.push({ type: "custom", customType, data });
		},
		on: (event: string, handler: Handler) => {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
		},
		events: {
			on: (event: string, handler: Handler) => {
				handlers.set(event, [...(handlers.get(event) ?? []), handler]);
			},
		},
	};
	const sessionFile = `/sessions/s-${++sessionCount}.jsonl`;
	const ctx = {
		ui: {
			setStatus: (key: string, text: string | undefined) => {
				statuses.set(key, text);
			},
			notify: (msg: string) => {
				notifications.push(msg);
			},
		},
		sessionManager: {
			getSessionFile: () => sessionFile,
			getSessionId: () => "session-1",
			getEntries: () => entries,
		},
	};
	extension(pi as unknown as ExtensionAPI);
	const startSession = async () => {
		for (const handler of handlers.get("session_start") ?? []) await handler({}, ctx);
	};
	return { statuses, notifications, commands, ctx, entries, startSession };
}

// Points PI_CODING_AGENT_DIR at a fresh directory holding the given config
// body, or no config file when body is null, so tests never read the real one.
async function withConfig(body: string | null, run: () => Promise<void>): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), "yolo-toggle-"));
	process.env.PI_CODING_AGENT_DIR = dir;
	if (body !== null) {
		const folder = join(dir, "extensions", "pi-permission-yolo-toggle");
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, "config.json"), body);
	}
	try {
		await run();
	} finally {
		delete process.env.PI_CODING_AGENT_DIR;
		rmSync(dir, { recursive: true, force: true });
	}
}

test("a session with no saved state and no config starts on and shows the lowercase status", async () => {
	await withConfig(null, async () => {
		const h = harness();
		await h.startSession();
		assert.equal(h.statuses.get(STATUS_KEY), "yolo");
	});
});

test("a config file sets the default and both status texts", async () => {
	const body = JSON.stringify({ defaultEnabled: false, statusOn: "ON", statusOff: "OFF" });
	await withConfig(body, async () => {
		const h = harness();
		await h.startSession();
		assert.equal(h.statuses.get(STATUS_KEY), "OFF");
	});
});

test("an empty status text clears the status instead of showing it", async () => {
	await withConfig(JSON.stringify({ statusOn: "" }), async () => {
		const h = harness();
		await h.startSession();
		assert.equal(h.statuses.get(STATUS_KEY), undefined);
	});
});

test("a config file that is not JSON keeps every default and is reported once", async () => {
	await withConfig("{ not json", async () => {
		const h = harness();
		await h.startSession();
		assert.equal(h.statuses.get(STATUS_KEY), "yolo");
		assert.equal(h.notifications.length, 1);
		assert.match(h.notifications[0] ?? "", /not valid JSON/);
	});
});

test("a config value of the wrong type keeps every default and is reported once", async () => {
	await withConfig(JSON.stringify({ defaultEnabled: "yes" }), async () => {
		const h = harness();
		await h.startSession();
		assert.equal(h.statuses.get(STATUS_KEY), "yolo");
		assert.equal(h.notifications.length, 1);
		assert.match(h.notifications[0] ?? "", /must be a boolean/);
	});
});

test("toggling off clears the status, saves the state, and a resumed session keeps it", async () => {
	await withConfig(null, async () => {
		const h = harness();
		await h.startSession();
		await h.commands.get("yolo")?.("", h.ctx);
		assert.equal(h.statuses.get(STATUS_KEY), undefined);
		assert.deepEqual(h.entries, [{ type: "custom", customType: "yolo-session-state", data: { enabled: false } }]);

		const resumed = harness(h.entries);
		await resumed.startSession();
		assert.equal(resumed.statuses.get(STATUS_KEY), undefined);
	});
});
