import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
	validateReplayDocument,
	verifyLiveSessionAgainstReplay,
	verifyReplayXmlHeader,
} from "./winReplayOracle.ts";

const REPLAY_CACHE = "/home/dev/.cache/vibeos-replays";

test("winReplayOracle validates real win11 boot & interactive replays", (t) => {
	const bootPath = path.join(REPLAY_CACHE, "win11", "boot-sequence.replay.json");
	const bootXmlPath = path.join(REPLAY_CACHE, "win11", "boot-sequence.replay.xml");
	const interPath = path.join(REPLAY_CACHE, "win11", "interactive-session.replay.json");
	if (!fs.existsSync(bootPath) || !fs.existsSync(bootXmlPath) || !fs.existsSync(interPath)) {
		t.skip(`replay cache absent under ${REPLAY_CACHE}/win11`);
		return;
	}

	const bootDoc = JSON.parse(fs.readFileSync(bootPath, "utf8"));
	const interDoc = JSON.parse(fs.readFileSync(interPath, "utf8"));
	const bootXml = fs.readFileSync(bootXmlPath, "utf8");

	assert.deepEqual(validateReplayDocument(bootDoc), []);
	assert.deepEqual(validateReplayDocument(interDoc), []);
	assert.equal(verifyReplayXmlHeader(bootXml, "win11", "boot-sequence"), true);
});

test("winReplayOracle catches live metric, HWND order, and API call order drift", (t) => {
	const bootPath = path.join(REPLAY_CACHE, "win11", "boot-sequence.replay.json");
	if (!fs.existsSync(bootPath)) {
		t.skip(`replay cache absent: ${bootPath}`);
		return;
	}
	const bootDoc = JSON.parse(fs.readFileSync(bootPath, "utf8"));

	const clean = verifyLiveSessionAgainstReplay(bootDoc, {
		edition: "win11",
		taskbarHeight: bootDoc.edition.taskbarHeight,
		titlebarHeight: bootDoc.edition.titlebarHeight,
		hwndClasses: bootDoc.windows.slice(0, 3).map((w) => w.className),
		apiCalls: bootDoc.apiCalls.slice(0, 3).map((c) => ({ dll: c.dll, api: c.api })),
	});
	assert.deepEqual(clean, []);

	const drifted = verifyLiveSessionAgainstReplay(bootDoc, {
		edition: "win11",
		taskbarHeight: 24,
		hwndClasses: ["WrongClass"],
		apiCalls: [{ dll: "user32.dll", api: "WrongApi" }],
	});
	assert.equal(drifted.length, 3);
	assert.deepEqual(
		drifted.map((f) => f.code),
		["METRIC_DRIFT", "WRONG_HWND_ORDER", "WRONG_API_ORDER"],
	);
});
