import { createElement } from "react";
import { AbsoluteFill, Freeze, Img, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import catalogue from "../../skills/animation-moves/animations.json";
// @ts-ignore: shared plain-JS drawing code (the validator and the HTML pages use it too)
import { TRANSITIONS, themeOf } from "../../scripts/lib/animation-draw.mjs";
// @ts-ignore
import { drawAt, isStage, scheduleAnimation, scheduleScene } from "../../scripts/lib/animation-schedule.mjs";
import { isMediaVisualSource } from "./visual-routing.mjs";

// Named animations from skills/animation-moves: scene.animations[] and scene.transition_in.
// The drawing itself is scripts/lib/animation-draw.mjs; this file turns its tree into React.

const find = (slug: string) => (catalogue as any).animations.find((a: any) => a.slug === slug);
const asset = (p: string) => (/^(https?:|data:)/.test(p) ? p : staticFile(p));

const toReact = (n: any, key?: number): any =>
  typeof n !== "object"
    ? n
    : createElement(n.tag === "img" ? (Img as any) : n.tag, { ...n.attrs, key, style: n.style }, ...(n.tag === "img" ? [] : n.children.map(toReact)));

// Same frame for the start of a move whatever the format or the render order.
const useClock = (item: any) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return item.at + ((frame - Math.round((item.at / 1000) * fps)) / fps) * 1000;
};

const Drawn = ({ item, brand, onMedia }: any) => {
  const { width, height } = useVideoConfig();
  const tree = drawAt(item, useClock(item), { width, height, brand, onMedia, asset });
  return tree ? toReact(tree) : null;
};

// One animation inside any component: <AnimationMove anim={{ move, props, at_ms }} brand={brand} />
export const AnimationMove = ({ anim, brand, scene, onMedia = false }: any) => {
  const { width, height, fps, durationInFrames } = useVideoConfig();
  const host = scene ?? { duration_ms: (durationInFrames / fps) * 1000 };
  return <Drawn item={scheduleAnimation(host, anim, find, { frame: { width, height } })} brand={brand} onMedia={onMedia} />;
};

export const AnimationsLayer = ({ scene, brand, isFirstScene = false }: any) => {
  const { width, height } = useVideoConfig();
  if (!scene.animations?.length) return null;
  // over a picture or another card, drawn text brings its own ground
  const onMedia = isMediaVisualSource(scene.visual?.source) || !isStage(scene);
  return (
    <AbsoluteFill>
      {scheduleScene(scene, find, { isFirstScene, frame: { width, height } }).map((item: any, i: number) => (
        <Drawn key={i} item={item} brand={brand} onMedia={onMedia} />
      ))}
    </AbsoluteFill>
  );
};

// Plays inside the first moments of the incoming scene: the outgoing one stays as its last
// frame, so the cut keeps its beat and the film keeps its length.
export const SceneTransition = ({ move, previous, previousFrames = 1, brand, children }: any) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const entry = find(move.move);
  const frames = Math.max(1, Math.round(((move.duration_ms ?? entry.duration_ms) / 1000) * fps));
  const on = frame < frames;
  const { accent } = themeOf(brand);
  const s: any = on
    ? TRANSITIONS[move.move]((frame + 1) / (frames + 1), { direction: move.direction, colour: move.colour, easing: move.easing ?? entry.easing, accent })
    : { out: {}, in: {} };
  // each layer keeps its own z-order, or a graphic of the old scene would show above the new one
  const layer = on ? { isolation: "isolate" as const } : {};
  const out = on ? (
    <AbsoluteFill key="out" style={{ ...layer, ...s.out }}>
      <Freeze frame={Math.max(0, previousFrames - 1)}>{previous}</Freeze>
    </AbsoluteFill>
  ) : null;
  const incoming = (
    <AbsoluteFill key="in" style={{ ...layer, ...s.in }}>
      {children}
    </AbsoluteFill>
  );
  return (
    <AbsoluteFill style={{ overflow: "hidden", backgroundColor: brand?.palette?.[0] ?? "#0b0b0f" }}>
      {out}
      {incoming}
      {s.cover ? <AbsoluteFill key="cover" style={{ ...layer, ...s.cover }} /> : null}
    </AbsoluteFill>
  );
};
