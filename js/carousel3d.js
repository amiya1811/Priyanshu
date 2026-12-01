/**
 * 3D Curved Perspective Video Card Gallery (Reference Video 1)
 * 1) Preloader (0% -> 100%): Cards sequentially deal clockwise into a tight,
 *    tilted 3D circular ring on the white backdrop (matching reference frames 0.5s-2.75s).
 * 2) Sky Reveal (morph 0 -> 1): The closed tilted ring unfolds smoothly across the
 *    sunlit cloudscape while all cards revolve and play muted loops simultaneously.
 * 3) Scroll Exit (scrollExit 0 -> 1): Pauses cards cleanly when scrolled into Ref 2.
 */

window.Carousel3D = (function () {
  const stage = document.getElementById("carousel-3d-stage");
  const viewport = document.getElementById("carousel-3d-viewport");
  const prevBtn = document.getElementById("carousel-prev-btn");
  const nextBtn = document.getElementById("carousel-next-btn");

  let cards = [];
  let items = [];
  let onSelectCb = null;
  let angleOffset = -0.35;
  let velocity = 0;
  let loadProgress = 0;
  let morph = 0;
  let scrollExit = 0;
  let pointerX = 0;
  let pointerY = 0;
  let isDragging = false;
  let dragStartX = 0;
  let lastPointerX = 0;
  let hasDragged = false;
  let rafId = null;
  let lastPlaySync = 0;
  let interactionsBound = false;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function buildCards(featuredVideos) {
    if (!stage) return;
    items = featuredVideos.slice();
    stage.innerHTML = "";
    cards = [];

    items.forEach((item, index) => {
      const thumbSrc = item.thumbUrl || "";
      const videoSrc = item.videoUrl || "";

      const card = document.createElement("div");
      card.className = "reel-card-3d" + (videoSrc ? "" : " is-placeholder");
      card.setAttribute("role", "listitem");
      card.setAttribute("tabindex", "0");
      card.setAttribute("aria-label", videoSrc ? `Play ${item.title} (${item.dur})` : `${item.title} — Empty reel slot`);
      card.setAttribute("data-cursor", videoSrc ? "PLAY" : "SLOT");

      const placeholder = document.createElement("div");
      placeholder.className = "reel-card-placeholder";
      placeholder.innerHTML = `
        <span class="placeholder-slot-num">${String(index + 1).padStart(2, "0")}</span>
        <span class="placeholder-frame-mark" aria-hidden="true">
          <svg viewBox="0 0 36 36" width="28" height="28" fill="none">
            <rect x="2" y="2" width="32" height="32" stroke="currentColor" stroke-width="1.2" />
            <polygon points="14,11 25,18 14,25" stroke="currentColor" stroke-width="1.3" fill="none" />
          </svg>
        </span>
      `;
      card.appendChild(placeholder);

      if (thumbSrc) {
        const img = document.createElement("img");
        img.src = thumbSrc;
        img.alt = item.title;
        img.loading = index < 12 ? "eager" : "lazy";
        img.addEventListener("error", () => {
          img.hidden = true;
          card.classList.add("is-placeholder");
        });
        card.appendChild(img);
      }

      const mini = document.createElement("div");
      mini.className = "reel-card-mini";
      mini.innerHTML = `<span>${item.category}</span><span>${videoSrc ? item.dur : `SLOT ${String(index + 1).padStart(2, "0")}`}</span>`;

      const pill = document.createElement("div");
      pill.className = "reel-card-pill";
      pill.innerHTML = `
        <span class="reel-card-pill-cat">${item.category}</span>
        <span class="reel-card-pill-title">${item.title}</span>
        <span class="reel-card-pill-meta">${videoSrc ? `${item.dur} &middot; ${item.tools}` : "Ready for upload"}</span>
      `;

      card.append(mini, pill);
      card._vid = null;
      card._videoSrc = videoSrc;
      card._thumbSrc = thumbSrc;

      card.addEventListener("mouseenter", () => {
        if (morph < 0.65) return;
        card.classList.add("is-hovering");
        ensureVideoPlaying(card);
      });

      card.addEventListener("mouseleave", () => {
        card.classList.remove("is-hovering");
      });

      card.addEventListener("click", () => {
        if (hasDragged || morph < 0.5 || !onSelectCb) return;
        onSelectCb(item.id);
      });

      card.addEventListener("keydown", (e) => {
        if ((e.key === "Enter" || e.key === " ") && onSelectCb) {
          e.preventDefault();
          onSelectCb(item.id);
        }
      });

      stage.appendChild(card);
      cards.push(card);
    });
  }

  function init(featuredVideos, onCardSelect) {
    if (!stage || !viewport) return;
    onSelectCb = onCardSelect;
    buildCards(featuredVideos);
    if (!interactionsBound) {
      bindInteractions();
      interactionsBound = true;
    }
    startLoop();
  }

  function updateItems(featuredVideos) {
    buildCards(featuredVideos);
  }

  function ensureVideoPlaying(card) {
    if (!card._videoSrc || morph < 0.65 || document.body.classList.contains("is-loading")) return;
    if (!card._vid) {
      const vid = document.createElement("video");
      vid.muted = true;
      vid.defaultMuted = true;
      vid.loop = true;
      vid.playsInline = true;
      vid.autoplay = true;
      vid.preload = "auto";
      if (card._thumbSrc) vid.poster = card._thumbSrc;
      vid.src = card._videoSrc;
      vid.dataset.playing = "0";
      vid.addEventListener("playing", () => {
        vid.dataset.playing = "1";
        card.classList.add("is-playing");
      });
      vid.addEventListener("error", () => {
        card.classList.remove("is-playing");
        card.classList.add("is-placeholder");
      });
      card.insertBefore(vid, card.querySelector(".reel-card-mini"));
      card._vid = vid;
    }
    const vid = card._vid;
    card.classList.add("is-playing");
    if (vid.paused) {
      const p = vid.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
    if (!vid.paused) {
      vid.dataset.playing = "1";
    }
  }

  function pauseCardVideo(card) {
    const vid = card._vid;
    if (!vid) return;
    if (!vid.paused) vid.pause();
    vid.dataset.playing = "0";
    card.classList.remove("is-playing");
  }

  function bindInteractions() {
    viewport.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      isDragging = true;
      hasDragged = false;
      dragStartX = e.clientX;
      lastPointerX = e.clientX;
    });

    window.addEventListener("pointermove", (e) => {
      const vw = window.innerWidth || 1;
      const vh = window.innerHeight || 1;
      pointerX = (e.clientX / vw - 0.5) * 2;
      pointerY = (e.clientY / vh - 0.5) * 2;

      if (!isDragging) return;
      const dxTotal = e.clientX - dragStartX;
      if (Math.abs(dxTotal) > 6) hasDragged = true;
      const stepX = e.clientX - lastPointerX;
      lastPointerX = e.clientX;
      velocity = stepX * 0.0024;
      angleOffset += velocity;
    });

    window.addEventListener("pointerup", () => {
      isDragging = false;
      setTimeout(() => {
        hasDragged = false;
      }, 60);
    });

    if (prevBtn) {
      prevBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        velocity += 0.085;
      });
    }

    if (nextBtn) {
      nextBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        velocity -= 0.085;
      });
    }
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function clamp01(v) {
    return Math.max(0, Math.min(1, v));
  }

  function renderFrame(now) {
    const count = cards.length || 1;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const isMobile = vw <= 640;
    const isTablet = vw > 640 && vw <= 1024;

    if (!reducedMotion && !isDragging) {
      // Gentle drift while ring forms so user clearly sees cards building a 360° circle, then smooth sky orbit
      const baseSpeed = lerp(0.0032, 0.002, morph);
      angleOffset += baseSpeed + velocity;
      velocity *= 0.92;
    }

    const loaderRX = isMobile ? 142 : isTablet ? 210 : Math.min(vw * 0.21, 275);
    const loaderRZ = isMobile ? 130 : isTablet ? 190 : Math.min(vw * 0.19, 245);
    const skyRX = isMobile ? 225 : isTablet ? 360 : Math.min(vw * 0.44, 620);
    const skyRZ = isMobile ? 170 : isTablet ? 275 : Math.min(vw * 0.36, 495);

    const ringRadiusX = lerp(loaderRX, skyRX, morph);
    const ringRadiusZ = lerp(loaderRZ, skyRZ, morph);

    // Exact diagonal 3D ring tilt matching reference frames (0.50s - 2.75s)
    const stageTiltX = lerp(-24, pointerY * -4.2, morph);
    const stageTiltZ = lerp(-16, 0, morph);
    const stageYaw = lerp(0, pointerX * 6.5, morph);

    const restY = vh < 780 ? -10 : 0;
    const exitScale = lerp(1, 0.78, scrollExit);
    const exitY = lerp(restY, -110, scrollExit);
    const exitOpacity = Math.max(0, 1 - scrollExit * 1.45);

    stage.style.transform = `translate3d(0, ${exitY}px, 0) scale(${exitScale}) rotateX(${stageTiltX}deg) rotateZ(${stageTiltZ}deg) rotateY(${stageYaw}deg)`;
    stage.style.opacity = String(exitOpacity);

    const step = (Math.PI * 2) / count;
    const shouldSyncPlayback = !now || now - lastPlaySync > 350;
    if (shouldSyncPlayback) lastPlaySync = now || 0;

    for (let i = 0; i < count; i++) {
      const card = cards[i];
      // Cards deal in sequentially clockwise around the halo as loadProgress advances 0 -> 1
      const threshold = (i / count) * 0.84;
      const dealT = reducedMotion ? 1 : clamp01((loadProgress - threshold) / 0.15);

      const theta = angleOffset + i * step;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);

      const x = sinT * ringRadiusX * lerp(1, 1.06, scrollExit);
      const zRing = cosT * ringRadiusZ;
      const zArc = -cosT * ringRadiusZ * 0.85 - 120;
      const z = lerp(zRing, zArc, morph);

      const yRing = Math.sin(theta) * -10;
      const yArc = -Math.abs(sinT) * 16 + 8;
      const y = lerp(yRing, yArc, morph) + (1 - dealT) * 24;

      const rotRing = (theta * 180) / Math.PI;
      const rotArc = -sinT * 46;
      const rotY = lerp(rotRing, rotArc, morph) + (1 - dealT) * 22;

      const depthNorm = (z + ringRadiusZ) / (ringRadiusZ * 2 + 1);
      const baseLoaderScale = isMobile ? 0.44 : isTablet ? 0.48 : 0.52;
      const baseSkyScale = isMobile ? 0.84 : isTablet ? 0.92 : 1.0;
      const cardScale = lerp(baseLoaderScale, baseSkyScale, morph) * lerp(0.76, 1.06, clamp01(depthNorm)) * lerp(0.55, 1, dealT);

      let cardOpacity = dealT;
      if (morph > 0.58 && cosT > 0.68) {
        cardOpacity *= Math.max(0, 1 - (cosT - 0.68) / 0.25);
      }

      card.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, ${z.toFixed(1)}px) rotateY(${rotY.toFixed(2)}deg) scale(${cardScale.toFixed(3)})`;
      card.style.opacity = cardOpacity.toFixed(3);
      card.style.zIndex = String(Math.round(1000 + z));
      card.style.pointerEvents = morph > 0.55 && cardOpacity > 0.18 && scrollExit < 0.55 ? "auto" : "none";

      if (shouldSyncPlayback && card._videoSrc && !reducedMotion) {
        if (scrollExit < 0.75 && dealT > 0.05 && morph >= 0.65 && !document.body.classList.contains("is-loading")) {
          ensureVideoPlaying(card);
        } else {
          pauseCardVideo(card);
        }
      }
    }

    viewport.style.pointerEvents = scrollExit < 0.55 && morph > 0.55 ? "auto" : "none";
  }

  function startLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    const tick = (now) => {
      renderFrame(now);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  return {
    init,
    updateItems,
    setLoadProgress(val) {
      loadProgress = clamp01(val);
    },
    setMorph(val) {
      morph = clamp01(val);
    },
    setScrollExit(val) {
      scrollExit = clamp01(val);
    }
  };
})();
