// Load every named font the compositor draws with, so `fontFamily: "Inter, ..."` resolves to
// the real font at frame 0 (not a silent system fallback). Side-effect import from index.ts.
import { loadFont } from "@remotion/google-fonts/Inter";
import { loadFont as loadMono } from "@remotion/google-fonts/IBMPlexMono";

export const { fontFamily } = loadFont();
export const { fontFamily: monoFamily } = loadMono("normal", {
  weights: ["400", "700"],
  subsets: ["latin", "latin-ext"],
});
