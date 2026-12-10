import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import {
  isDialogueScene,
  resolveSpeaker,
  validateDialogueManifest,
  estimateDialogueMs,
  buildFfmpegConcatArgs,
  concatTurnAudio,
  produceDialogueScene,
  buildDialogueCues,
  dialogueToSrt,
  dialogueToVtt,
} from "../scripts/lib/dialogue.mjs";
import { validate, loadRegistry } from "../scripts/validate-manifest.mjs";
import { approvalHash, isApproved, estimateCost, sceneMs } from "../scripts/lib/manifest-lib.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function makeTwoSpeakerManifest() {
  return {
    version: "1",
    title: "dialogue-test",
    mode: "dialogue",
    format: ["16:9"],
    fps: 30,
    brand: { palette: ["#111111", "#ffd24a"], tone: "dramatic" },
    characters: {
      envoy: {
        name: "The Envoy",
        voice_id: "voice-envoy-01",
        tone: "calm baritone",
        character_ref: "refs/envoy.png",
        color: "#ffd24a",
      },
      clerk: {
        name: "Chief Clerk",
        voice_id: "voice-clerk-02",
        tts_provider: "kokoro",
        tone: "anxious, clipped",
        character_ref: "refs/clerk.png",
        color: "#ffffff",
      },
    },
    scenes: [
      {
        id: "s1",
        type: "dialogue",
        title: "The Antechamber",
        visual: {
          source: "code",
          component: "TitleCard",
          props: { headline: "The Antechamber" },
        },
        dialogue: [
          {
            speaker: "envoy",
            text: "Who signed this order?",
            text_fr: "Qui a signé cet ordre ?",
            emotion: "cold",
            pause_ms: 350,
            shot: { size: "medium", angle: "eye", motion: "push" },
          },
          {
            speaker: "clerk",
            text: "No one, Excellency.",
            text_fr: "Personne, Excellence.",
            emotion: "whispered",
            pause_ms: 250,
            shot: { size: "close", angle: "high", motion: "static" },
          },
        ],
      },
    ],
  };
}

test("manifest.schema.json supports dialogue mode, characters registry, dialogue turns, and produced timing fields", () => {
  const schema = JSON.parse(
    readFileSync(join(ROOT, "skills/manifest/schema/manifest.schema.json"), "utf8"),
  );
  assert.ok(schema.properties.mode.enum.includes("dialogue"));
  assert.ok(schema.properties.characters, "top-level characters registry must exist");
  assert.ok(schema.properties.subtitles, "top-level subtitles config must exist");
  assert.ok(schema.definitions.character, "definitions.character must exist");
  assert.ok(schema.definitions.dialogue_turn, "definitions.dialogue_turn must exist");

  const sceneProps = schema.definitions.scene.properties;
  assert.ok(sceneProps.type.enum.includes("dialogue"));
  assert.ok(sceneProps.dialogue, "scene.dialogue must exist");
  assert.ok(sceneProps._dialogue_timings, "scene._dialogue_timings must exist");
  assert.ok(sceneProps._shot_switches, "scene._shot_switches must exist");
  assert.ok(!schema.definitions.scene.required.includes("tts_script"), "tts_script should be optional for dialogue scenes");
});

test("7-character ensemble keeps consistent voice_id, character_ref, and tone across interleaved cuts", () => {
  const roles = ["envoy", "clerk", "minister", "general", "scribe", "guard", "courier"];
  const characters = Object.fromEntries(
    roles.map((r, i) => [
      r,
      {
        name: r.toUpperCase(),
        voice_id: `voice-${i + 1}`,
        character_ref: `refs/${r}.png`,
        tone: `tone-${i + 1}`,
      },
    ]),
  );

  // Interleave all 7 characters across 14 turns (2 turns each)
  const turns = [...roles, ...roles].map((speaker, idx) => ({
    speaker,
    text: `Line ${idx + 1} from ${speaker}.`,
    emotion: idx % 2 === 0 ? "measured" : "urgent",
  }));

  const seenVoices = new Map();
  const seenRefs = new Map();
  for (const turn of turns) {
    const res = resolveSpeaker(turn, characters);
    assert.equal(res.ok, true, res.error || "expected speaker to resolve");
    if (seenVoices.has(turn.speaker)) {
      assert.equal(res.resolved.voice_id, seenVoices.get(turn.speaker));
      assert.equal(res.resolved.character_ref, seenRefs.get(turn.speaker));
    } else {
      seenVoices.set(turn.speaker, res.resolved.voice_id);
      seenRefs.set(turn.speaker, res.resolved.character_ref);
    }
    assert.ok(res.resolved.tone.includes(turn.emotion));
  }
  assert.equal(seenVoices.size, 7);
});

test("validateDialogueManifest catches missing speaker bindings, missing voice_id, empty dialogue, and bad pause_ms", () => {
  // 1. Unknown speaker with case-mismatch hint
  const m1 = makeTwoSpeakerManifest();
  m1.scenes[0].dialogue[0].speaker = "Envoy"; // wrong case
  const r1 = validate(m1);
  assert.equal(r1.pass, false);
  const e1 = r1.errors.find((e) => e.gate === "dialogue");
  assert.ok(e1, "must report dialogue gate error");
  assert.match(e1.message, /did you mean "envoy"/i);

  // 2. Completely undeclared speaker lists available characters
  const m2 = makeTwoSpeakerManifest();
  m2.scenes[0].dialogue[1].speaker = "spy";
  const r2 = validate(m2);
  assert.equal(r2.pass, false);
  const e2 = r2.errors.find((e) => e.gate === "dialogue");
  assert.match(e2.message, /speaker "spy" is not declared/i);
  assert.match(e2.message, /envoy, clerk/);

  // 3. Declared character without voice_id
  const m3 = makeTwoSpeakerManifest();
  delete m3.characters.clerk.voice_id;
  const r3 = validate(m3);
  assert.equal(r3.pass, false);
  assert.ok(r3.errors.some((e) => e.gate === "dialogue" && /no voice_id configured/i.test(e.message)));

  // 4. Empty dialogue array on dialogue scene
  const m4 = makeTwoSpeakerManifest();
  m4.scenes[0].dialogue = [];
  const r4 = validate(m4);
  assert.equal(r4.pass, false);
  assert.ok(r4.errors.some((e) => e.gate === "dialogue" && /non-empty dialogue array/i.test(e.message)));

  // 5. Negative pause_ms and empty text
  const m5 = makeTwoSpeakerManifest();
  m5.scenes[0].dialogue[0].pause_ms = -50;
  m5.scenes[0].dialogue[1].text = "   ";
  const r5 = validate(m5);
  assert.equal(r5.pass, false);
  assert.ok(r5.errors.some((e) => e.gate === "dialogue" && /pause_ms must be a non-negative/i.test(e.message)));
  assert.ok(r5.errors.some((e) => e.gate === "dialogue" && /missing non-empty text/i.test(e.message)));

  // 6. mode: "dialogue" with no dialogue scenes
  const m6 = {
    version: "1",
    title: "no-dialogue",
    mode: "dialogue",
    format: ["16:9"],
    scenes: [
      { id: "s1", tts_script: "Just narration", visual: { source: "code", component: "TitleCard", props: {} } },
    ],
  };
  const r6 = validateDialogueManifest(m6);
  assert.ok(r6.errors.some((e) => /requires at least one scene with a non-empty dialogue/i.test(e.message)));
});

test("produceDialogueScene routes per-character voices, offsets word/turn timings, builds shot switches, and keeps approvalHash stable", () => {
  const manifest = makeTwoSpeakerManifest();
  manifest.scenes[0].dialogue.push({
    speaker: "envoy",
    text: "Check the ledger again.",
    phonetic: "Check the led-jer uh-gain.",
    text_fr: "Vérifiez encore le registre.",
    shot: { size: "close", angle: "low", motion: "push" },
  });

  // Approve before production
  manifest.approval = { hash: approvalHash(manifest), by: "reviewer", at: "2026-12-10T00:00:00Z" };
  assert.equal(isApproved(manifest), true);

  const calls = [];
  let concatArgsCaptured = null;

  const mockDurations = [1200, 900, 1500];
  const result = produceDialogueScene({
    scene: manifest.scenes[0],
    manifest,
    projDir: "/tmp/mock-project",
    synthesizeTurn: ({ turn, index, resolved, outPath, outRel }) => {
      calls.push({
        index,
        speaker: resolved.speaker,
        voice_id: resolved.voice_id,
        tone: resolved.tone,
        provider: resolved.tts_provider,
        text: turn.phonetic || turn.text,
        outPath,
      });
      const dur = mockDurations[index];
      const words = (turn.phonetic || turn.text).split(/\s+/);
      const step = Math.floor(dur / words.length);
      return {
        audio_path: outPath,
        audio_rel: outRel,
        duration_ms: dur,
        word_timings: words.map((word, wi) => ({
          word,
          start_ms: wi * step,
          end_ms: (wi + 1) * step - 20,
        })),
      };
    },
    concatAudio: (segments, outPath) => {
      concatArgsCaptured = { segments, outPath };
      return { audio_path: outPath };
    },
  });

  // Per-character voice routing
  assert.equal(calls.length, 3);
  assert.equal(calls[0].voice_id, "voice-envoy-01");
  assert.equal(calls[0].tone, "calm baritone, cold");
  assert.equal(calls[1].voice_id, "voice-clerk-02");
  assert.equal(calls[1].provider, "kokoro");
  assert.equal(calls[1].tone, "anxious, clipped, whispered");
  assert.equal(calls[2].voice_id, "voice-envoy-01");

  // Exact cumulative timing:
  // turn 0: 0..1200 (+350 pause -> 1550)
  // turn 1: 1550..2450 (+250 pause -> 2700)
  // turn 2: 2700..4200 (+0 pause on final turn -> 4200)
  assert.equal(result.duration_ms, 4200);
  assert.equal(manifest.scenes[0].duration_ms, 4200);
  assert.equal(manifest.scenes[0]._audio, "audio/s1.mp3");

  const dt = manifest.scenes[0]._dialogue_timings;
  assert.equal(dt.length, 3);
  assert.deepEqual(
    dt.map((t) => [t.speaker, t.start_ms, t.end_ms, t.pause_after_ms]),
    [
      ["envoy", 0, 1200, 350],
      ["clerk", 1550, 2450, 250],
      ["envoy", 2700, 4200, 0],
    ],
  );

  // Word timings are offset into scene time and carry speaker + turn_index
  const clerkWords = manifest.scenes[0].word_timings.filter((w) => w.speaker === "clerk");
  assert.equal(clerkWords.length, 3);
  assert.equal(clerkWords[0].start_ms, 1550);
  assert.equal(clerkWords[0].turn_index, 1);

  // Phonetic display alignment preserved display words on turn 2
  const turn2Words = manifest.scenes[0].word_timings.filter((w) => w.turn_index === 2);
  assert.deepEqual(
    turn2Words.map((w) => w.word),
    ["Check", "the", "ledger", "again."],
  );
  assert.equal(turn2Words[0].start_ms, 2700);

  // Shot switches match turn spans and character_ref
  const sw = manifest.scenes[0]._shot_switches;
  assert.equal(sw.length, 3);
  assert.equal(sw[0].character_ref, "refs/envoy.png");
  assert.equal(sw[0].start_ms, 0);
  assert.equal(sw[0].end_ms, 1550);
  assert.equal(sw[1].character_ref, "refs/clerk.png");
  assert.equal(sw[1].start_ms, 1550);
  assert.equal(sw[1].end_ms, 2700);
  assert.equal(sw[2].end_ms, 4200);

  // Concatenation received exact segment pauses
  assert.equal(concatArgsCaptured.segments.length, 3);
  assert.deepEqual(
    concatArgsCaptured.segments.map((s) => s.pause_after_ms),
    [350, 250, 0],
  );

  // Produced dialogue fields MUST NOT invalidate approvalHash
  assert.equal(isApproved(manifest), true);

  // Creative edit to a dialogue line MUST invalidate approvalHash
  manifest.scenes[0].dialogue[0].text = "Changed line.";
  assert.equal(isApproved(manifest), false);
});

test("concatTurnAudio stitches real synthetic WAV turns with exact ffmpeg beat pauses (zero network)", () => {
  const dir = mkdtempSync(join(tmpdir(), "vf-dialogue-concat-"));
  try {
    const t0 = join(dir, "turn0.wav");
    const t1 = join(dir, "turn1.wav");
    const out = join(dir, "scene.mp3");

    // Generate two 0.5s sine-wave tones locally with ffmpeg
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=0.5",
      t0,
    ]);
    execFileSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "sine=frequency=660:duration=0.5",
      t1,
    ]);

    const segments = [
      { audio_path: t0, pause_after_ms: 400 },
      { audio_path: t1, pause_after_ms: 0 },
    ];
    const { filterComplex } = buildFfmpegConcatArgs(segments, out);
    assert.match(filterComplex, /apad=pad_dur=0\.400/);
    assert.match(filterComplex, /concat=n=2:v=0:a=1\[out\]/);

    concatTurnAudio(segments, out);
    assert.equal(existsSync(out), true);

    const durSec = parseFloat(
      execFileSync("ffprobe", [
        "-v", "error",
        "-show_entries", "format=duration",
        "-of", "csv=p=0",
        out,
      ]).toString(),
    );
    // Expected: 0.5 + 0.4 + 0.5 = 1.4s (MP3 encoder padding adds ~0.05s)
    assert.ok(durSec >= 1.35 && durSec <= 1.55, `expected ~1.4s stitched audio, got ${durSec}s`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildDialogueCues, dialogueToSrt, and dialogueToVtt emit speaker-attributed and bilingual EN/FR subtitles", () => {
  const manifest = makeTwoSpeakerManifest();
  manifest.scenes[0].duration_ms = 2700;
  manifest.scenes[0]._dialogue_timings = [
    {
      index: 0,
      speaker: "envoy",
      speaker_name: "The Envoy",
      text: "Who signed this order?",
      text_fr: "Qui a signé cet ordre ?",
      start_ms: 0,
      end_ms: 1200,
    },
    {
      index: 1,
      speaker: "clerk",
      speaker_name: "Chief Clerk",
      text: "No one, Excellency.",
      text_fr: "Personne, Excellence.",
      start_ms: 1550,
      end_ms: 2450,
    },
  ];

  // Bilingual with speaker labels (default)
  const biCues = buildDialogueCues(manifest, { lang: "bilingual", speakerLabels: true });
  assert.equal(biCues.length, 2);
  assert.equal(biCues[0].text, "The Envoy: Who signed this order?\nQui a signé cet ordre ?");
  assert.equal(biCues[1].start_ms, 1550);
  assert.equal(biCues[1].end_ms, 2450);

  const srt = dialogueToSrt(biCues);
  assert.match(srt, /00:00:00,000 --> 00:00:01,200/);
  assert.match(srt, /The Envoy: Who signed this order\?\nQui a signé cet ordre \?/);
  assert.match(srt, /00:00:01,550 --> 00:00:02,450/);

  const vtt = dialogueToVtt(biCues);
  assert.ok(vtt.startsWith("WEBVTT\n\n"));
  assert.match(vtt, /00:00:01\.550 --> 00:00:02\.450/);

  // Primary-only with bracket speaker labels
  const enCues = buildDialogueCues(manifest, { lang: "primary", labelStyle: "bracket" });
  assert.equal(enCues[0].text, "[The Envoy] Who signed this order?");

  // Secondary (FR) without speaker labels
  const frCues = buildDialogueCues(manifest, { lang: "secondary", speakerLabels: false });
  assert.equal(frCues[1].text, "Personne, Excellence.");
});

test("estimateCost counts per-turn TTS calls using per-character provider overrides", () => {
  const manifest = makeTwoSpeakerManifest();
  const registry = loadRegistry();
  // clerk uses core/free kokoro; envoy uses default paid elevenlabs
  const est = estimateCost(manifest, registry);
  const ttsCalls = est.calls.filter((c) => c.capability === "tts");
  assert.equal(ttsCalls.length, 1, "only the paid elevenlabs turn should count as a paid TTS call");
  assert.equal(ttsCalls[0].provider, "elevenlabs");
  assert.ok(sceneMs(manifest.scenes[0]) === estimateDialogueMs(manifest.scenes[0]));
  assert.equal(isDialogueScene(manifest.scenes[0]), true);
});

test("examples/dialogue.manifest.example.json passes validate-manifest with zero errors and exports SRT/VTT via CLI", () => {
  const examplePath = join(ROOT, "examples/dialogue.manifest.example.json");
  const raw = readFileSync(examplePath, "utf8");
  const manifest = JSON.parse(raw);

  // Stealth check
  assert.equal(/emmanuel|al amal/i.test(raw), false, "example manifest must obey stealth rules");

  const res = validate(manifest, { registry: loadRegistry() });
  assert.equal(res.pass, true, JSON.stringify(res.errors, null, 2));
  assert.equal(res.errors.length, 0);
  assert.equal(Object.keys(manifest.characters).length, 3);

  const dir = mkdtempSync(join(tmpdir(), "vf-dialogue-cli-"));
  try {
    const outBase = join(dir, "subs");
    const stdout = execFileSync(
      "node",
      [join(ROOT, "scripts/dialogue-subtitles.mjs"), examplePath, "--out", outBase],
      { encoding: "utf8" },
    );
    assert.match(stdout, /6 cues/);
    const srt = readFileSync(`${outBase}.srt`, "utf8");
    const vtt = readFileSync(`${outBase}.vtt`, "utf8");
    assert.match(srt, /The Envoy:/);
    assert.match(srt, /Chief Clerk:/);
    assert.match(srt, /The Minister:/);
    assert.ok(vtt.startsWith("WEBVTT\n\n"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
