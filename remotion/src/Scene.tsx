import {
  AbsoluteFill,
  Audio,
  Img,
  OffthreadVideo,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
  interpolate,
} from "remotion";
import { components } from "./components";
import { Captions } from "./Captions";
import { GraphicsLayer } from "./Graphics";
import { AnimationsLayer } from "./Animations";
import {
  isMediaVisualSource,
  isParallaxVisual,
  computeParallaxTitleState,
  resolveVisualRenderer,
} from "./visual-routing.mjs";

// Assets are staged into remotion/public/<project>/... by the compositor adapter,
// so they resolve via staticFile. Code-source scenes need no asset (the zero-key path).
const asset = (p: string) => (p?.startsWith("http") ? p : staticFile(p));

const sceneMs = (s: any) =>
  s.duration_ms ?? (s.duration_estimate_s ?? 4) * 1000;

// Ken-Burns: gives stills cinematic motion (push / pan / handheld drift) keyed off
// visual.shot.motion. Always slightly over-scaled so drift never reveals frame edges.
// objectPosition lets a still bias its crop (e.g. keep a right-of-centre subject in 9:16).
const KenBurns = ({ src, shot, durationMs, fit, position }: any) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const total = Math.max(1, (durationMs / 1000) * fps);
  const p = Math.min(1, Math.max(0, frame / total));
  const motion = shot?.motion || "push";

  let scale = interpolate(p, [0, 1], [1.04, 1.1]);
  let tx = 0;
  let ty = 0;
  if (motion === "pan") {
    scale = 1.1;
    tx = interpolate(p, [0, 1], [-3, 3]);
  } else if (motion === "handheld") {
    scale = interpolate(p, [0, 1], [1.06, 1.12]);
    tx = interpolate(p, [0, 1], [-1.4, 1.2]);
    ty = interpolate(p, [0, 1], [1, -1]);
  } else if (motion === "static") {
    scale = interpolate(p, [0, 1], [1.02, 1.06]);
  }

  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      <Img
        src={src}
        style={{
          width: "100%",
          height: "100%",
          objectFit: fit || "cover",
          objectPosition: position || "center",
          transform: `scale(${scale}) translate(${tx}%, ${ty}%)`,
        }}
      />
    </AbsoluteFill>
  );
};

// Reusable parallax title layer used by both multi-plane Parallax25D and flat KenBurns fallback.
const ParallaxTitle = ({ scene, brand, durationMs, isFirstScene = false, zIndexOverride }: any) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const v = scene.visual ?? {};
  const cfg = v.parallax ?? {};
  const accent = brand?.palette?.[1] ?? "#8b5cf6";
  const textColor = brand?.palette?.[2] ?? "#f8fafc";
  const font = brand?.font ?? "Inter, system-ui, sans-serif";
  const isPortrait = height > width;
  const overlayObj = typeof v.overlay === "string" ? { text: v.overlay } : v.overlay ?? {};
  const headline = cfg.headline || cfg.title || overlayObj.text || v.props?.headline || v.title || "";
  const eyebrow = cfg.eyebrow || overlayObj.eyebrow || v.props?.eyebrow || "";
  const subtitle = cfg.subtitle || v.subtitle || v.props?.subtext || "";
  if (!headline && !eyebrow && !subtitle) return null;

  const titleZ = zIndexOverride ?? (cfg.title_position === "front" ? 5 : 2);
  const titleAlign = cfg.title_align || "center";
  const titleJustify = titleAlign === "upper" ? "flex-start" : titleAlign === "lower" ? "flex-end" : "center";
  const titlePad = isPortrait
    ? titleAlign === "upper"
      ? "310px 136px 520px 136px"
      : titleAlign === "lower"
        ? "300px 136px 540px 136px"
        : "300px 136px 520px 136px"
    : titleAlign === "upper"
      ? "11% 8% 6% 8%"
      : titleAlign === "lower"
        ? "6% 8% 12% 8%"
        : "6% 8%";

  const state = computeParallaxTitleState(frame / fps, durationMs / 1000, {
    isFrame0: isFirstScene,
    revealAtS: typeof cfg.title_reveal_at_s === "number" ? cfg.title_reveal_at_s : 0,
  });

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        zIndex: titleZ,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: titleJustify,
        padding: titlePad,
        textAlign: "center",
        fontFamily: font,
        opacity: state.opacity,
        transform: `translateY(${state.y}px) scale(${state.scale})`,
      }}
    >
      {eyebrow ? (
        <div
          style={{
            display: "inline-block",
            padding: "8px 22px",
            borderRadius: 999,
            background: "rgba(9,13,22,0.72)",
            border: `1.5px solid ${accent}`,
            color: accent,
            fontSize: isPortrait ? 20 : Math.round(width * 0.012),
            fontWeight: 800,
            letterSpacing: 2.5,
            textTransform: "uppercase",
            marginBottom: 20,
          }}
        >
          {eyebrow}
        </div>
      ) : null}
      {headline ? (
        <div
          style={{
            color: textColor,
            fontWeight: 900,
            fontSize: isPortrait ? 68 : Math.round(width * 0.05),
            lineHeight: 1.06,
            textShadow: "0 8px 36px rgba(0,0,0,0.82)",
            maxWidth: isPortrait ? 800 : "82%",
          }}
        >
          {headline}
        </div>
      ) : null}
      {subtitle ? (
        <div
          style={{
            color: "#e2e8f0",
            fontWeight: 600,
            fontSize: isPortrait ? 26 : Math.round(width * 0.016),
            marginTop: 18,
            textShadow: "0 4px 20px rgba(0,0,0,0.85)",
          }}
        >
          {subtitle}
        </div>
      ) : null}
    </div>
  );
};

// 2.5D NB3 Unstack Parallax: animates 2-3 depth planes (bg -> title reveal -> mid? -> fg)
// with differential Z-push so foreground subjects occlude the title in depth.
const Parallax25D = ({ scene, brand, durationMs, isFirstScene = false }: any) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const total = Math.max(1, (durationMs / 1000) * fps);
  const p = Math.min(1, Math.max(0, frame / total));
  const v = scene.visual ?? {};
  const cfg = v.parallax ?? {};
  const pushStrength = typeof cfg.push_strength === "number" ? Math.max(0.2, Math.min(2.5, cfg.push_strength)) : 1;

  const rawPlanes: any[] = Array.isArray(cfg.planes) && cfg.planes.length
    ? cfg.planes
    : cfg.bg && cfg.fg
      ? [
          { role: "bg", path: cfg.bg, depth: 0 },
          ...(cfg.mid ? [{ role: "mid", path: cfg.mid, depth: 0.5 }] : []),
          { role: "fg", path: cfg.fg, depth: 1 },
        ]
      : Array.isArray(v._parallax_planes)
        ? v._parallax_planes
        : [];

  const planes = rawPlanes
    .filter((pl) => pl?.path)
    .slice(0, 3)
    .map((pl, idx, arr) => {
      const role = pl.role || (idx === 0 ? "bg" : idx === arr.length - 1 ? "fg" : "mid");
      const depth = typeof pl.depth === "number" ? pl.depth : role === "bg" ? 0 : role === "fg" ? 1 : 0.5;
      const scaleFrom = pl.scale_from ?? +(1.04 - depth * 0.04).toFixed(4);
      const scaleTo = pl.scale_to ?? +(scaleFrom + (0.08 + depth * 0.12) * pushStrength).toFixed(4);
      const xFrom = pl.x_from ?? +((-0.8 + depth * 2.4) * pushStrength).toFixed(3);
      const xTo = pl.x_to ?? +((0.8 - depth * 2.4) * pushStrength).toFixed(3);
      const yFrom = pl.y_from ?? +((0.4 + depth * 0.8) * pushStrength).toFixed(3);
      const yTo = pl.y_to ?? +((-0.4 - depth * 0.8) * pushStrength).toFixed(3);
      return { ...pl, role, depth, scaleFrom, scaleTo, xFrom, xTo, yFrom, yTo };
    })
    .sort((a, b) => a.depth - b.depth)
    .map((pl, idx, arr) => ({ ...pl, zIndex: idx === 0 ? 1 : arr.length === 3 && idx === 1 ? 3 : 4 }));

  return (
    <AbsoluteFill style={{ overflow: "hidden", perspective: 1200 }}>
      {planes.map((pl, idx) => {
        const scale = interpolate(p, [0, 1], [pl.scaleFrom, pl.scaleTo]);
        const tx = interpolate(p, [0, 1], [pl.xFrom, pl.xTo]);
        const ty = interpolate(p, [0, 1], [pl.yFrom, pl.yTo]);
        return (
          <div
            key={`${pl.role}-${idx}`}
            style={{
              position: "absolute",
              inset: "-4%",
              width: "108%",
              height: "108%",
              zIndex: pl.zIndex,
              transform: `scale(${scale}) translate(${tx}%, ${ty}%)`,
            }}
          >
            <Img
              src={asset(pl.path)}
              style={{
                width: "100%",
                height: "100%",
                objectFit: v.fit || "cover",
                objectPosition: v.objectPosition || "center",
              }}
            />
          </div>
        );
      })}
      <div
        style={{
          position: "absolute",
          inset: 0,
          zIndex: 2,
          background: "radial-gradient(ellipse at 50% 45%, rgba(9,13,22,0.12) 0%, rgba(9,13,22,0.48) 100%)",
        }}
      />
      <ParallaxTitle scene={scene} brand={brand} durationMs={durationMs} isFirstScene={isFirstScene} />
    </AbsoluteFill>
  );
};

// Text OVER a photo/clip — a lower-third or centred hero line, so narration/hook/quotes ride
// on the real footage instead of a flat text card. eyebrow = small kicker; text = the line.
const Overlay = ({ overlay, brand }: any) => {
  const frame = useCurrentFrame();
  const accent = brand?.palette?.[1] ?? "#3B82F6";
  const font = brand?.font ?? "Inter, system-ui, sans-serif";
  const o = typeof overlay === "string" ? { text: overlay } : overlay;
  const center = o.position === "center";
  const opacity = interpolate(frame, [0, 14], [0, 1], {
    extrapolateRight: "clamp",
  });
  const { width } = useVideoConfig();
  return (
    <AbsoluteFill
      style={{
        justifyContent: center ? "center" : "flex-end",
        alignItems: center ? "center" : "flex-start",
        padding: center ? "8%" : "0 7% 9%",
        textAlign: center ? "center" : "left",
        fontFamily: font,
      }}
    >
      <div style={{ opacity, maxWidth: "86%" }}>
        {o.eyebrow ? (
          <div
            style={{
              color: accent,
              fontWeight: 800,
              fontSize: Math.round(width * 0.016),
              letterSpacing: 2,
              textTransform: "uppercase",
              marginBottom: 12,
              textShadow: "0 2px 14px rgba(0,0,0,0.6)",
            }}
          >
            {o.eyebrow}
          </div>
        ) : null}
        <div
          style={{
            color: "#fff",
            fontWeight: 800,
            fontSize: Math.round(width * (center ? 0.046 : 0.034)),
            lineHeight: 1.15,
            textShadow: "0 3px 22px rgba(0,0,0,0.75)",
          }}
        >
          {o.text}
        </div>
      </div>
    </AbsoluteFill>
  );
};

// Bottom scrim so overlay/caption text stays legible over bright footage.
const Scrim = ({ center }: any) => (
  <AbsoluteFill
    style={{
      background: center
        ? "radial-gradient(ellipse at center, rgba(3,16,40,0.35) 0%, rgba(3,16,40,0.72) 100%)"
        : "linear-gradient(to top, rgba(3,16,40,0.82) 0%, rgba(3,16,40,0.25) 34%, rgba(3,16,40,0) 60%)",
    }}
  />
);

const TechTestPlaceholder = ({ scene }: any) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const p = Math.min(1, Math.max(0, frame / Math.max(1, durationInFrames)));
  const sec = (t: number) => `${(t / 1000).toFixed(2)}s`;
  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#0a1018",
        color: "#cbd5e1",
        fontFamily: "Inter, system-ui, sans-serif",
        justifyContent: "center",
        alignItems: "center",
        padding: "6%",
      }}
    >
      <div
        style={{
          border: "2px dashed #38bdf8",
          borderRadius: 12,
          padding: "40px 56px",
          maxWidth: 1100,
          width: "100%",
          background: "rgba(15, 23, 42, 0.85)",
        }}
      >
        <div style={{ color: "#f59e0b", fontSize: 22, fontWeight: 700, letterSpacing: 2, marginBottom: 14 }}>
          INTERNAL QA TECH TEST PLACEHOLDER — NO MEDIA ASSET
        </div>
        <div style={{ fontSize: 44, fontWeight: 800, color: "#f8fafc", marginBottom: 12 }}>
          {scene.id}{scene.title ? ` — ${scene.title}` : ""}
        </div>
        <div style={{ fontSize: 24, color: "#94a3b8", marginBottom: 18 }}>
          {scene.in_ms != null && scene.out_ms != null ? `${sec(scene.in_ms)} → ${sec(scene.out_ms)}` : ""}
          {scene.camera_side ? ` · Camera: ${scene.camera_side}` : ""}
          {scene.eye_state ? ` · Eye: ${scene.eye_state}` : ""}
          {scene.requires_lipsync ? " · Lip-sync: YES" : ""}
        </div>
        {scene.placeholder_label ? (
          <div style={{ fontSize: 26, color: "#e2e8f0", marginBottom: 22 }}>{scene.placeholder_label}</div>
        ) : null}
        <div style={{ height: 6, width: "100%", background: "#1e293b", borderRadius: 3, overflow: "hidden" }}>
          <div style={{ height: "100%", width: `${(p * 100).toFixed(2)}%`, background: "#38bdf8" }} />
        </div>
      </div>
    </AbsoluteFill>
  );
};

// still = the outgoing picture of a transition: drawn, but silent and without captions
export const Scene = ({ scene, sceneIndex = 0, brand, mode, still = false }: any) => {
  const v = scene.visual ?? {};
  const bg = brand?.palette?.[0] ?? "#0b0b0f";
  const hasMedia = !!v.asset && isMediaVisualSource(v.source);
  const isMusic = mode === "music";
  const isFirstScene = sceneIndex === 0;
  const isParallaxFallback = visualKindCheck();
  function visualKindCheck() {
    return isParallaxVisual(v);
  }

  const visualKind = resolveVisualRenderer(scene, { mode });
  let visual: any;
  if (visualKind === "placeholder") {
    visual = <TechTestPlaceholder scene={scene} />;
  } else if (visualKind === "code") {
    // pass the narration as a default body; let the agent's props (headline/subtext/
    // eyebrow/value/label/bg/accent) override. Do NOT pass scene.title — it's an
    // internal label, not on-screen copy.
    const C = components[v.component] ?? components.TitleCard;
    const card = <C text={scene.tts_script} {...(v.props || {})} brand={brand} />;
    // a card with graphics moves up and leaves the lower third to them
    visual = scene.graphics?.length ? (
      <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: "66%" }}>
        {card}
      </div>
    ) : (
      card
    );
  } else if (visualKind === "parallax_2_5d") {
    visual = <Parallax25D scene={scene} brand={brand} durationMs={sceneMs(scene)} isFirstScene={isFirstScene} />;
  } else if (visualKind === "ken_burns") {
    visual = (
      <AbsoluteFill>
        <KenBurns
          src={asset(v.asset)}
          shot={v.shot}
          durationMs={sceneMs(scene)}
          fit={v.fit}
          position={v.objectPosition}
        />
        {isParallaxFallback ? (
          <ParallaxTitle
            scene={scene}
            brand={brand}
            durationMs={sceneMs(scene)}
            isFirstScene={isFirstScene}
            zIndexOverride={5}
          />
        ) : null}
      </AbsoluteFill>
    );
  } else if (visualKind === "video") {
    visual = (
      <OffthreadVideo
        src={asset(v.asset)}
        muted={still || (isMusic && !scene.keep_clip_audio)}
        style={{ width: "100%", height: "100%", objectFit: "cover" }}
      />
    );
  } else {
    // Degrade gracefully: no produced asset yet → title-card fallback.
    const C = components.TitleCard;
    visual = <C text={scene.tts_script} brand={brand} />;
  }

  const overlayOnMedia = hasMedia && v.overlay && !isParallaxFallback;
  const scrim =
    hasMedia &&
    visualKind !== "parallax_2_5d" &&
    (v.overlay || isParallaxFallback || (scene.captions !== "none" && scene.word_timings?.length));

  return (
    <AbsoluteFill style={{ backgroundColor: bg }}>
      {visual}
      {scrim ? <Scrim center={v.overlay?.position === "center"} /> : null}
      {overlayOnMedia ? <Overlay overlay={v.overlay} brand={brand} /> : null}
      <AnimationsLayer scene={scene} brand={brand} isFirstScene={isFirstScene} />
      <GraphicsLayer scene={scene} brand={brand} />
      {!still && scene._audio ? <Audio src={asset(scene._audio)} /> : null}
      {(still ? [] : scene._sfx ?? []).map((p: string, i: number) => (
        <Audio key={i} src={asset(p)} volume={brand?.sfx_volume ?? 0.7} />
      ))}
      {!still && scene.captions !== "none" && scene.word_timings?.length ? (
        <Captions words={scene.word_timings} brand={brand} />
      ) : null}
    </AbsoluteFill>
  );
};
