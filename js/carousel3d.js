/**
 * Shared Cloudinary Delivery URL Optimizer (zero DB mutation; transforms URLs at render time)
 */
window.PortfolioMedia = (function () {
  const CLOUDINARY_RE = /^(https:\/\/res\.cloudinary\.com\/[^/]+\/(video|image)\/upload\/)(.+)$/i;
  const TRANSFORM_TOKEN_RE = /^(?:[a-z]{1,3}_[^,/]+(?:,[a-z]{1,3}_[^,/]+)*)$/i;

  function splitCloudinaryUrl(url) {
    if (!url || typeof url !== "string") return null;
    const match = url.match(CLOUDINARY_RE);
    if (!match) return null;

    const prefix = match[1];
    const kind = match[2].toLowerCase();
    const rest = match[3];
    const qIdx = rest.indexOf("?");
    const pathPart = qIdx >= 0 ? rest.slice(0, qIdx) : rest;
    const query = qIdx >= 0 ? rest.slice(qIdx) : "";
    const segments = pathPart.split("/").filter(Boolean);
    const preserved = [];

    while (segments.length > 1 && !/^v\d+$/i.test(segments[0]) && TRANSFORM_TOKEN_RE.test(segments[0])) {
      const seg = segments.shift();
      seg.split(",").forEach((tok) => {
        if (/^so_/i.test(tok)) preserved.push(tok);
      });
    }

    return { prefix, kind, tail: segments.join("/") + query, preserved };
  }

  function viewportWidth() {
    return typeof window !== "undefined" ? window.innerWidth || 1280 : 1280;
  }

  function optimizeVideoUrl(url, preset = "inline") {
    const parsed = splitCloudinaryUrl(url);
    if (!parsed || parsed.kind !== "video") return url || "";

    const isMobile = viewportWidth() <= 640;
    let width = isMobile ? 540 : 800;
    let quality = "q_auto";

    if (preset === "carousel") {
      width = isMobile ? 400 : 540;
      quality = "q_auto";
    } else if (preset === "vault") {
      width = isMobile ? 420 : 520;
      quality = "q_auto";
    } else if (preset === "modal") {
      width = isMobile ? 1080 : 1920;
      quality = "q_auto:good";
    }

    const tx = `f_auto,${quality},vc_auto,w_${width},c_limit`;
    return `${parsed.prefix}${tx}/${parsed.tail}`;
  }

  function optimizeImageUrl(url, maxWidth) {
    const parsed = splitCloudinaryUrl(url);
    if (!parsed) return url || "";
    const width = Math.max(160, Math.round(maxWidth || (viewportWidth() <= 640 ? 480 : 720)));
    const tokens = [];
    parsed.preserved.forEach((tok) => tokens.push(tok));
    tokens.push("f_auto", "q_auto", `w_${width}`, "c_limit");
    return `${parsed.prefix}${tokens.join(",")}/${parsed.tail}`;
  }

  function deriveVideoPosterUrl(videoUrl, maxWidth) {
    const parsed = splitCloudinaryUrl(videoUrl);
    if (!parsed || parsed.kind !== "video") return "";
    const width = Math.max(160, Math.round(maxWidth || (viewportWidth() <= 640 ? 420 : 540)));
    const posterTail = parsed.tail.replace(/\.(mp4|mov|webm|m4v|mkv)(\?.*)?$/i, ".jpg$2");
    const tokens = parsed.preserved.filter((t) => /^so_/i.test(t));
    if (!tokens.length) tokens.push("so_1");
    tokens.push("f_auto", "q_auto:eco", `w_${width}`, "c_limit");
    return `${parsed.prefix}${tokens.join(",")}/${posterTail}`;
  }

  return {
    optimizeVideoUrl,
    optimizeImageUrl,
    deriveVideoPosterUrl
  };
})();

/**
 * 3D Curved Perspective Video Card Gallery (Reference Video 1)
 * 1) Preloader (0% -> 100%): Cards sequentially deal clockwise into a tight,
 *    tilted 3D circular ring on the white backdrop (matching reference frames 0.5s-2.75s).
 * 2) Sky Reveal (morph 0 -> 1): The closed tilted ring unfolds smoothly across the
 *    sunlit cloudscape while front-facing cards revolve and play smoothly.
 * 3) Scroll Exit (scrollExit 0 -> 1): Pauses cards & rAF cleanly when scrolled into Ref 2.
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
  let loopAsleep = false;
  let wasHiddenExit = false;
  let cachedVw = window.innerWidth || 1280;
  let cachedVh = window.innerHeight || 800;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function refreshViewportMetrics() {
    cachedVw = window.innerWidth || 1280;
    cachedVh = window.innerHeight || 800;
  }

  function isBlockingModalOpen() {
    return document.body.classList.contains("modal-open");
  }

  function wakeLoop() {
    if (!stage || !viewport) return;
    if (loopAsleep && !document.hidden && !isBlockingModalOpen()) {
      loopAsleep = false;
      startLoop();
    }
  }

  function buildCards(featuredVideos) {
    if (!stage) return;
    items = featuredVideos.slice();
    stage.innerHTML = "";
    cards = [];
    wasHiddenExit = false;

    const media = window.PortfolioMedia;

    items.forEach((item, index) => {
      const rawVideoSrc = item.videoUrl || "";
      const rawThumbSrc = item.thumbUrl || "";
      const videoSrc = media ? media.optimizeVideoUrl(rawVideoSrc, "carousel") : rawVideoSrc;
      const thumbSrc = rawThumbSrc
        ? (media ? media.optimizeImageUrl(rawThumbSrc, 520) : rawThumbSrc)
        : (media && rawVideoSrc ? media.deriveVideoPosterUrl(rawVideoSrc, 480) : "");

      const card = document.createElement("div");
      card.className = "reel-card-3d" + (rawVideoSrc ? "" : " is-placeholder");
      card.setAttribute("role", "listitem");
      card.setAttribute("tabindex", "0");
      card.setAttribute("aria-label", rawVideoSrc ? `Play ${item.title} (${item.dur})` : `${item.title} — Empty reel slot`);
      card.setAttribute("data-cursor", rawVideoSrc ? "PLAY" : "SLOT");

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
        img.loading = index < 8 ? "eager" : "lazy";
        img.decoding = "async";
        img.addEventListener("error", () => {
          img.hidden = true;
          if (!rawVideoSrc) card.classList.add("is-placeholder");
        });
        card.appendChild(img);
      }

      const mini = document.createElement("div");
      mini.className = "reel-card-mini";
      mini.innerHTML = `<span>${item.category}</span><span>${rawVideoSrc ? item.dur : `SLOT ${String(index + 1).padStart(2, "0")}`}</span>`;

      const pill = document.createElement("div");
      pill.className = "reel-card-pill";
      pill.innerHTML = `
        <span class="reel-card-pill-cat">${item.category}</span>
        <span class="reel-card-pill-title">${item.title}</span>
        <span class="reel-card-pill-meta">${rawVideoSrc ? `${item.dur} &middot; ${item.tools}` : "Ready for upload"}</span>
      `;

      card.append(mini, pill);
      card._vid = null;
      card._videoSrc = videoSrc;
      card._thumbSrc = thumbSrc;
      card._frontScore = -1;
      card._errored = false;

      card.addEventListener("mouseenter", () => {
        if (morph < 0.65 || scrollExit >= 0.7 || isBlockingModalOpen()) return;
        card.classList.add("is-hovering");
        lastPlaySync = 0;
        syncActiveCardVideos();
      });

      card.addEventListener("mouseleave", () => {
        card.classList.remove("is-hovering");
        lastPlaySync = 0;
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

    wakeLoop();
  }

  function init(featuredVideos, onCardSelect) {
    if (!stage || !viewport) return;
    refreshViewportMetrics();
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

  function ensureCardVideoMounted(card) {
    if (card._vid || card._errored || !card._videoSrc) return card._vid;
    const vid = document.createElement("video");
    vid.muted = true;
    vid.defaultMuted = true;
    vid.loop = true;
    vid.playsInline = true;
    vid.preload = "metadata";
    if (card._thumbSrc) vid.poster = card._thumbSrc;
    vid.src = card._videoSrc;
    vid.dataset.playing = "0";
    vid.addEventListener("playing", () => {
      vid.dataset.playing = "1";
      card.classList.add("is-playing");
    });
    vid.addEventListener("waiting", () => {
      vid.dataset.playing = "0";
    });
    vid.addEventListener("error", () => {
      card._errored = true;
      card.classList.remove("is-playing");
      detachCardVideo(card);
    });
    card.insertBefore(vid, card.querySelector(".reel-card-mini"));
    card._vid = vid;
    return vid;
  }

  function ensureVideoPlaying(card) {
    if (!card._videoSrc || card._errored || morph < 0.65 || scrollExit >= 0.7 || isBlockingModalOpen() || document.hidden || document.body.classList.contains("is-loading")) {
      return;
    }
    const vid = ensureCardVideoMounted(card);
    if (!vid) return;
    if (vid.readyState >= 2) {
      card.classList.add("is-playing");
    }
    if (vid.paused) {
      const p = vid.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
    if (!vid.paused && vid.readyState >= 2) {
      vid.dataset.playing = "1";
      card.classList.add("is-playing");
    }
  }

  function pauseCardVideo(card, shouldDetach = false) {
    const vid = card._vid;
    card.classList.remove("is-playing");
    if (!vid) return;
    if (!vid.paused) vid.pause();
    vid.dataset.playing = "0";
    if (shouldDetach) detachCardVideo(card);
  }

  function detachCardVideo(card) {
    const vid = card._vid;
    if (!vid) return;
    try {
      vid.pause();
      vid.removeAttribute("src");
      vid.load();
      vid.remove();
    } catch (_) {}
    card._vid = null;
  }

  function pauseAllVideos(detachAll = false) {
    for (let i = 0; i < cards.length; i++) {
      pauseCardVideo(cards[i], detachAll);
    }
  }

  function syncActiveCardVideos() {
    if (
      reducedMotion ||
      document.hidden ||
      isBlockingModalOpen() ||
      document.body.classList.contains("is-loading") ||
      morph < 0.65 ||
      scrollExit >= 0.68
    ) {
      pauseAllVideos(scrollExit >= 0.88);
      return;
    }

    const isMobile = cachedVw <= 768;
    const maxPlaying = isMobile ? 1 : 2;
    const candidates = [];

    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      if (!card._videoSrc || card._errored) continue;
      const isHovering = card.classList.contains("is-hovering");
      // Front panoramic arc has cosT < 0 (frontScore = -cosT > 0)
      if (isHovering || card._frontScore > 0.25) {
        candidates.push({ card, score: (isHovering ? 10 : 0) + card._frontScore });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const activeSet = new Set();
    for (let i = 0; i < Math.min(maxPlaying, candidates.length); i++) {
      activeSet.add(candidates[i].card);
    }

    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      if (!card._videoSrc) continue;
      if (activeSet.has(card)) {
        ensureVideoPlaying(card);
      } else {
        // Release decoder when rotated to the back arc so total active media elements remain tiny
        const farInBack = card._frontScore < -0.25 && !card.classList.contains("is-hovering");
        pauseCardVideo(card, farInBack);
      }
    }
  }

  function bindInteractions() {
    let resizeDebounce = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeDebounce);
      resizeDebounce = setTimeout(refreshViewportMetrics, 120);
    }, { passive: true });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        pauseAllVideos(false);
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        loopAsleep = true;
      } else {
        lastPlaySync = 0;
        wakeLoop();
      }
    });

    viewport.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      isDragging = true;
      hasDragged = false;
      dragStartX = e.clientX;
      lastPointerX = e.clientX;
    });

    window.addEventListener("pointermove", (e) => {
      if (scrollExit >= 0.99 && !isDragging) return;
      const vw = cachedVw || 1;
      const vh = cachedVh || 1;
      pointerX = (e.clientX / vw - 0.5) * 2;
      pointerY = (e.clientY / vh - 0.5) * 2;

      if (!isDragging) return;
      const dxTotal = e.clientX - dragStartX;
      if (Math.abs(dxTotal) > 6) hasDragged = true;
      const stepX = e.clientX - lastPointerX;
      lastPointerX = e.clientX;
      velocity = stepX * 0.0024;
      angleOffset += velocity;
    }, { passive: true });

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
        lastPlaySync = 0;
        wakeLoop();
      });
    }

    if (nextBtn) {
      nextBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        velocity -= 0.085;
        lastPlaySync = 0;
        wakeLoop();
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
    const heroCompletelyExited = scrollExit >= 0.99 && morph >= 0.99 && !document.body.classList.contains("is-loading");
    if (heroCompletelyExited) {
      if (!wasHiddenExit) {
        stage.style.opacity = "0";
        stage.style.visibility = "hidden";
        viewport.style.pointerEvents = "none";
        pauseAllVideos(true);
        wasHiddenExit = true;
      }
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      loopAsleep = true;
      return;
    }

    if (wasHiddenExit) {
      stage.style.visibility = "visible";
      wasHiddenExit = false;
    }

    const count = cards.length || 1;
    const vw = cachedVw;
    const vh = cachedVh;
    const isMobile = vw <= 640;
    const isTablet = vw > 640 && vw <= 1024;

    if (!reducedMotion && !isDragging && !isBlockingModalOpen()) {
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

    const stageTiltX = lerp(-24, pointerY * -4.2, morph);
    const stageTiltZ = lerp(-16, 0, morph);
    const stageYaw = lerp(0, pointerX * 6.5, morph);

    const restY = vh < 780 ? -10 : 0;
    const exitScale = lerp(1, 0.78, scrollExit);
    const exitY = lerp(restY, -110, scrollExit);
    const exitOpacity = Math.max(0, 1 - scrollExit * 1.45);

    stage.style.transform = `translate3d(0, ${exitY.toFixed(1)}px, 0) scale(${exitScale.toFixed(3)}) rotateX(${stageTiltX.toFixed(2)}deg) rotateZ(${stageTiltZ.toFixed(2)}deg) rotateY(${stageYaw.toFixed(2)}deg)`;
    stage.style.opacity = exitOpacity.toFixed(3);

    const step = (Math.PI * 2) / count;
    const shouldSyncPlayback = !now || now - lastPlaySync > 320;
    if (shouldSyncPlayback) lastPlaySync = now || 0;

    for (let i = 0; i < count; i++) {
      const card = cards[i];
      const threshold = (i / count) * 0.84;
      const dealT = reducedMotion ? 1 : clamp01((loadProgress - threshold) / 0.15);

      const theta = angleOffset + i * step;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      card._frontScore = -cosT;

      const x = sinT * ringRadiusX * lerp(1, 1.06, scrollExit);
      const zRing = cosT * ringRadiusZ;
      const zArc = -cosT * ringRadiusZ * 0.85 - 120;
      const z = lerp(zRing, zArc, morph);

      const yRing = sinT * -10;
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
    }

    if (shouldSyncPlayback) {
      syncActiveCardVideos();
    }

    viewport.style.pointerEvents = scrollExit < 0.55 && morph > 0.55 ? "auto" : "none";
  }

  function startLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    loopAsleep = false;
    const tick = (now) => {
      renderFrame(now);
      if (!loopAsleep) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
  }

  return {
    init,
    updateItems,
    pauseAllVideos,
    requestSync() {
      lastPlaySync = 0;
      wakeLoop();
      syncActiveCardVideos();
    },
    setLoadProgress(val) {
      loadProgress = clamp01(val);
      wakeLoop();
    },
    setMorph(val) {
      morph = clamp01(val);
      wakeLoop();
    },
    setScrollExit(val) {
      const next = clamp01(val);
      scrollExit = next;
      if (next < 0.99) {
        wakeLoop();
      } else if (!wasHiddenExit) {
        renderFrame(performance.now());
      }
    }
  };
})();
