import { AbsoluteFill } from "remotion";

// An empty stage in the brand background, for a scene that is drawn by scene.animations[].
export const AnimationStage = ({ bg, brand }: any) => (
  <AbsoluteFill style={{ backgroundColor: bg ?? brand?.palette?.[0] ?? "#0b0b0f" }} />
);
