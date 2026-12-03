# Measured sample-frame gate delivery

Planning documentation only: `commands/video.md`, `commands/render.md`, and
`commands/sample-frame-gate.md`, plus this report. Based on fresh `origin/master`
(`de6715d`); this repository has no `origin/main`. Existing branches and all 28 PRs
were checked; no duplicate sample gate was found.

## Acceptance evidence

1. **Planning flow requires a restated plan and one sample frame before full render.**
   PASS: Phase A step 2b and Phase D step 9 link the required gate; render step 1b
   applies it to all formats and direct adapters. Explicit `--at` selects one timestamp;
   `--samples 1` alone would sample every scene.
2. **Measured sample runtime and explicit cost estimate or honest unknown are recorded without claiming sample implies full-render quality.**
   PASS (workflow contract): the project record requires measured `sample_frame_ms`,
   `estimated_total_s`, `estimated_cost`, evidence, assumptions, source revisions and
   status. Unknown is recorded honestly and blocks proceeding. The document distinguishes
   wall time from timeline duration and explicitly limits what a still can prove.
   No project measurement is fabricated; this change defines the required record.
3. **No paid calls, full render, production changes or sends occur; diff is scoped to the gate.**
   PASS for pipeline operations: no provider generation, project full render, deployment,
   production change or human message. Existing local preview tests did generate a
   synthetic 10-second navy video fixture with ffmpeg, then delete it; this is test
   fixture generation, not an authored project render. No external spend occurred.
4. **Deliverable is pushed on a branch with report docs/reports/hb1503-sample-frame.md (or evidenced blocker report) and checks cited.**
   Branch: `docs/hb1503-sample-frame`; this report ships in the same commit. Push and PR
   verification are reported by the executor after publication.

## Checks and limitations

- `node --test tests/video-skill.test.mjs tests/preview-sheet.test.mjs`: 5/5 passed,
  Node v22.23.5. Existing tests cover preview payloads and documentation hygiene.
- `git diff --check`: passed.
- Scope: exactly the four Markdown files listed above; no executable or permission change.
- The orchestration agent consumes the gate and blocks further work. The raw render CLI
  is unchanged and does not mechanically enforce this documentation contract.
- No project sample or full video was rendered to claim operational adoption or quality.
  Existing final-video/duration QA and human spend authorization remain required.
