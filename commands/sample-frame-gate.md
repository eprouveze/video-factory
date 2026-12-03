# Measured sample-frame planning gate

Required by `/video-factory:video` during planning and `/video-factory:render` before
any full encode. This is an agent workflow gate, not a CLI enforcement claim. Direct
adapter calls must follow it too. It adds checks; it grants no spending authority and
never replaces storyboard approval, approval hashes, budget caps or final video QA.

1. **Restate the plan before rendering.** In `<project>/sample-frame-gate.md`, state the
   intended audience/outcome, scene sequence, authored duration and frame count, compositor,
   formats/resolution, fps, assets and any proposed paid generation. Record the manifest
   hash, asset revisions, render settings and machine. Select one representative demanding
   frame inside the authored timeline and explain why; do not silently clamp its timestamp.
2. **Render exactly one sample frame locally.** Use existing local assets or explicitly
   labelled placeholders. Do not call production or a paid provider to prepare the sample.
   If dependencies/assets are unavailable, record `BLOCKED` and stop. For each distinct
   target format/settings, use one explicit timestamp (seconds) with the existing preview:

   ```bash
   /usr/bin/time -p node scripts/render-manifest.mjs <project> --preview --at <seconds> --format 16:9 --out <project>/output/sample-frame.jpg
   ```

   `--samples 1` alone means one frame **per scene**, not one frame total. Check the
   returned tile count is exactly one and open the image: verify layout, crop, contrast
   and asset presence. Record the command, exit status, artifact, timestamp/frame index,
   inspection result and `sample_frame_ms` from measured `real` wall time times 1000.
   The adapter's `duration_ms` describes the timeline, not sample render runtime.
3. **Report estimates before proceeding.** Record `estimated_total_s` and `estimated_cost`
   with currency, calculation, assumptions, rate source/date, and uncertainty. A simple
   `sample_frame_ms / 1000 * authored_frame_count` is only a rough serial extrapolation:
   sample startup/bundling, encoding, parallelism and scene complexity differ. Never call
   it a guaranteed runtime or a measured full-render result. Include every target format,
   proposed provider generation/retries and any billed compute. Local sample external
   API cost can be zero; that does not make the proposed pipeline free. When a rate or
   workload is unavailable, write `unknown` plus the missing input, never invent zero.
4. **Decide and record `PASS` or `BLOCKED`.** The orchestration agent reads this evidence
   before the storyboard approval and again immediately before full render. Missing or
   failed sample evidence, unresolved visual defects, unknown cost/time, or estimates
   beyond the approved budget/runtime allowance block continuation. Show the evidence to
   the human; unresolved estimates or changed scope need explicit resolution and the
   existing approvals before continuing. Never invent a spending threshold or approve
   on the human's behalf. Changed manifest/assets/settings invalidate the old sample.

The record must include the restated plan, source revisions, sample evidence,
`sample_frame_ms`, `estimated_total_s`, `estimated_cost`, assumptions/unknowns, existing
approval reference and gate status/reason. An honest unknown is a valid recorded result,
but not a pass. The consumer is the planning/render orchestration agent: `BLOCKED` means
it must not invoke a full render or paid generation.

One still cannot establish motion, timing, lip-sync, audio, continuity, duration fidelity
or full-render quality. Retain the contact-sheet, authored-duration and final-video QA
checks after this gate. Placeholder inspection proves only placeholder composition;
rerun on the final assets before encoding.
