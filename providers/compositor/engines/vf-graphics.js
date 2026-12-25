/* Video Factory HyperFrames Overlay Kit:
 * Renders all 12 explaining graphics (counter, bar, gauge, tally, stamp, tag, label, terminal, chat, strike, checklist, timeline),
 * the corner through_line state device, and word-by-word animated captions driven deterministically by seek time `t`.
 */
(function (global) {
  "use strict";

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function slotStyle(slot, isPortrait) {
    const padX = isPortrait ? "16px" : "56px";
    const padT = isPortrait ? "16px" : "56px";
    const padB = isPortrait ? "128px" : "200px";
    switch (slot) {
      case "tl": return `top: ${padT}; left: ${padX};`;
      case "tr": return `top: ${padT}; right: ${padX};`;
      case "ml": return `top: 50%; left: ${padX}; transform: translateY(-50%);`;
      case "mr": return `top: 50%; right: ${padX}; transform: translateY(-50%);`;
      case "bl": return `bottom: ${padB}; left: ${padX};`;
      case "br": return `bottom: ${padB}; right: ${padX};`;
      case "center": return isPortrait
        ? "top: 56%; left: 50%; transform: translate(-50%, -50%);"
        : "top: 57%; left: 50%; transform: translate(-50%, -50%);";
      default: return `bottom: ${isPortrait ? "136px" : "210px"}; right: ${padX};`;
    }
  }

  function easeOut(k) {
    return 1 - Math.pow(1 - clamp(k, 0, 1), 3);
  }

  // s = seconds since the graphic entered. Item delays match remotion/src/Graphics.tsx.
  function renderGraphicBody(g, p, s) {
    const k = g.kind;
    const progress = clamp(s / 0.7, 0, 1);
    const item = (i, step, dur) => clamp((s - i * step) / dur, 0, 1);
    if (k === "counter") {
      const from = Number(p.from ?? 0);
      const to = Number(p.to ?? p.value ?? 100);
      const dec = Number(p.decimals ?? 0);
      const val = (from + (to - from) * easeOut(s / Number(p.roll_s ?? 0.7))).toFixed(dec);
      return `<div class="vf-num">${esc(p.prefix || "")}${esc(val)}${esc(p.suffix || "")}</div>${p.label ? `<div class="vf-sub">${esc(p.label)}</div>` : ""}`;
    }
    if (k === "bar") {
      const items = Array.isArray(p.items) ? p.items : [];
      const max = Number(p.max || Math.max(1, ...items.map((x) => Number(x.value || 0))));
      return items.map((it, i) => {
        const pct = clamp((Number(it.value || 0) / max) * 100 * item(i, 0.18, 0.5), 0, 100);
        return `<div class="vf-bar-row"><span>${esc(it.label)}</span><div class="vf-bar-track"><div class="vf-bar-fill" style="width:${pct.toFixed(1)}%"></div></div><span>${esc(it.value)}${esc(p.unit || "")}</span></div>`;
      }).join("");
    }
    if (k === "gauge") {
      const val = clamp(Number(p.value ?? 0.5), 0, Number(p.max || 1));
      const pct = clamp((val / Number(p.max || 1)) * 100 * easeOut(s / 0.8), 0, 100);
      return `<div class="vf-num">${esc(p.display || `${Math.round(pct)}%`)}</div><div class="vf-bar-track"><div class="vf-bar-fill" style="width:${pct.toFixed(1)}%"></div></div>${p.label ? `<div class="vf-sub">${esc(p.label)}</div>` : ""}`;
    }
    if (k === "tally") {
      const total = clamp(Number(p.count ?? 5), 1, 60);
      const lit = Number(p.lit ?? 3);
      const pips = Array.from({ length: total }, (_, i) => `<span class="vf-pip ${i < lit && item(i, 0.05, 0.12) >= 1 ? "lit" : ""}"></span>`).join("");
      return `<div class="vf-tally">${pips}</div>${p.label ? `<div class="vf-sub">${esc(p.label)}</div>` : ""}`;
    }
    if (k === "stamp") {
      return `<div class="vf-stamp" style="transform: rotate(${Number(p.rotate ?? -6)}deg)">${esc(p.text || g.title || "VERIFIED")}</div>`;
    }
    if (k === "tag") {
      return `<div class="vf-tag">${esc(p.text || "")}</div>${p.sub ? `<div class="vf-sub">${esc(p.sub)}</div>` : ""}`;
    }
    if (k === "label") {
      return `<div class="vf-label-main">${esc(p.text || "")}</div>${p.source ? `<div class="vf-sub">Source: ${esc(p.source)}</div>` : ""}`;
    }
    if (k === "terminal") {
      const lines = Array.isArray(p.lines) ? p.lines : [String(p.text || "$ ready")];
      const shown = Math.max(1, Math.ceil(lines.length * progress));
      return `<pre class="vf-term">${lines.slice(0, shown).map(esc).join("\n")}</pre>`;
    }
    if (k === "chat") {
      const msgs = Array.isArray(p.messages) ? p.messages : [{ from: "user", text: p.text || "" }];
      return msgs.map((m, i) => `<div class="vf-chat" style="opacity:${item(i, 0.55, 0.18).toFixed(2)}"><b>${esc(m.from)}:</b> ${esc(m.text)}</div>`).join("");
    }
    if (k === "strike") {
      return `<div class="vf-strike"><s>${esc(p.text || "")}</s>${p.replace ? ` <span class="vf-replace">${esc(p.replace)}</span>` : ""}</div>`;
    }
    if (k === "checklist") {
      const items = Array.isArray(p.items) ? p.items : [];
      return items.map((it, i) => `<div class="vf-chk">${item(i, 0.3, 0.2) >= 1 ? "✓" : "○"} ${esc(typeof it === "string" ? it : it.label || "")}</div>`).join("");
    }
    if (k === "timeline") {
      const pts = Array.isArray(p.points) ? p.points : [];
      return pts.map((pt, i) => `<div class="vf-tl" style="opacity:${item(i, 0.2, 0.3).toFixed(2)}"><b>${esc(pt.label)}</b><span>${esc(pt.value)}</span></div>`).join("");
    }
    return `<div class="vf-sub">${esc(p.text || k)}</div>`;
  }

  function mountVideoFactoryOverlays(stage) {
    const data = global.__EXPLAINER_DATA__ || {};
    const hud = document.getElementById("vf-hud");
    const tlEl = document.getElementById("vf-through-line");
    const capEl = document.getElementById("word-captions");
    const graphics = data.graphics || [];
    const throughLine = data.through_line || null;
    const words = data.words || [];

    const isPortrait = Number(data.height || 0) > Number(data.width || 0);
    const gNodes = graphics.map((g, idx) => {
      const el = document.createElement("div");
      el.id = `vf-g-${idx}`;
      el.className = `vf-graphic vf-g-${g.kind}${g.panel === false ? " no-panel" : ""} vf-slot-${g.slot || "br"}`;
      el.style.cssText = `position:absolute;z-index:25;opacity:0;${slotStyle(g.slot, isPortrait)}`;
      if (hud) hud.appendChild(el);
      return { g, el };
    });

    function update(t) {
      // 1. Explaining graphics anchored to exact spoken words
      for (const item of gNodes) {
        const g = item.g;
        const t0 = Number(g.start_s || 0);
        const t1 = Number(g.end_s || data.duration || 60);
        if (t < t0 || t > t1) {
          item.el.style.display = "none";
          item.el.style.opacity = "0";
          continue;
        }
        item.el.style.display = "block";
        const enter = t0 <= 0.05 ? 1 : clamp((t - t0) / 0.35, 0, 1);
        const exit = t1 - t < 0.2 ? clamp((t1 - t) / 0.2, 0, 1) : 1;
        item.el.style.opacity = String(enter * exit);
        const title = g.title ? `<div class="vf-g-title">${esc(g.title)}</div>` : "";
        item.el.innerHTML = title + renderGraphicBody(g, g.props || {}, t0 <= 0.05 && t === 0 ? Infinity : t - t0);
      }

      // 2. Through-line corner device
      if (tlEl && throughLine && Array.isArray(throughLine.states) && throughLine.states.length) {
        let activeState = throughLine.states[0];
        let prevState = null;
        for (const st of throughLine.states.slice(1)) {
          if (t < Number(st.start_s || 0)) continue;
          prevState = activeState;
          activeState = st;
        }
        let shown = activeState.value ?? "";
        const k = (t - Number(activeState.start_s || 0)) / 0.6;
        const rolls = ["counter", "progress"].includes(throughLine.kind ?? "counter");
        if (rolls && typeof shown === "number") {
          if (prevState && typeof prevState.value === "number") {
            shown = prevState.value + (shown - prevState.value) * easeOut(k);
          }
          // one precision for the whole film, or the number changes width when it lands
          const digits = throughLine.states.map((st) => (String(st.value).split(".")[1] || "").length);
          shown = shown.toFixed(Number(throughLine.decimals ?? Math.max(...digits)));
        }
        const val = `${throughLine.prefix || ""}${shown}${throughLine.suffix || ""}`;
        tlEl.innerHTML = `${throughLine.label ? `<div class="vf-tl-lbl">${esc(throughLine.label)}</div>` : ""}<div class="vf-tl-val">${esc(val)}</div>`;
      }

      // 3. Word-by-word highlighted captions
      if (capEl && words.length) {
        const curScene = (data.scenes || []).find((s) => t >= s.start && t < s.end);
        const sceneWords = curScene
          ? words.filter((w) => (w.scene ? w.scene === curScene.id : (w.end > curScene.start && w.start < curScene.end - 0.001)))
          : [];
        if (!sceneWords.length) {
          capEl.style.opacity = "0";
        } else {
          capEl.style.opacity = "1";
          capEl.innerHTML = sceneWords
            .map((w) => {
              const active = t >= w.start && t <= w.end;
              const spoken = t > w.end;
              const cls = active ? "vf-w active" : spoken ? "vf-w spoken" : "vf-w";
              return `<span class="${cls}">${esc(w.text)}</span>`;
            })
            .join(" ");
        }
      }
    }

    if (stage && typeof stage.onTick === "function") {
      stage.onTick(update);
    }
    update(0);
    return { update };
  }

  global.VFOverlays = { mount: mountVideoFactoryOverlays };
})(window);
