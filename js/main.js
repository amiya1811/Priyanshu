/**
 * Main Application Entry — Hydrates Portfolio from SQLite Database (/api/reels),
 * Public Read-Only All Reels Pop-Up, Working Contact API, Light/Dark Theme Toggle,
 * Background Music & Secret Authenticated Studio Settings Console.
 */

(function () {
  const DATA = window.PORTFOLIO_DATA;
  if (!DATA) return;

  const baseSlots = (DATA.videos || []).map((v) => ({
    ...v,
    videoUrl: v.videoUrl || "",
    thumbUrl: v.thumbUrl || "",
    isPlaceholder: !v.videoUrl
  }));

  let reels = baseSlots.slice();
  let extraReels = [];
  let slotMap = new Map(baseSlots.map((s) => [s.id, s]));
  let videoMap = new Map(reels.map((v) => [v.id, v]));
  let currentFilter = "ALL";
  let currentAdminSlotFilter = "ALL";
  let setVaultFilter = null;
  const ADMIN_TOKEN_KEY = "priyanshu_studio_token";
  const THEME_KEY = "priyanshu_theme";
  const SLOT_TAG_RE = /\s*\[\[slot:([a-z0-9_-]+)\]\]\s*/i;

  function parseSlotMeta(rawDesc) {
    const text = String(rawDesc || "");
    const match = text.match(SLOT_TAG_RE);
    const slotId = match ? match[1] : "";
    const cleanDesc = text.replace(SLOT_TAG_RE, " ").trim();
    return { slotId, cleanDesc };
  }

  function encodeSlotMeta(cleanDesc, slotId) {
    const clean = String(cleanDesc || "").replace(SLOT_TAG_RE, " ").trim();
    return slotId ? (clean ? `${clean} [[slot:${slotId}]]` : `[[slot:${slotId}]]`) : clean;
  }

  function getSlotPlacements(slot) {
    const places = [];
    const featuredIdx = baseSlots.filter((s) => s.ref1Featured).findIndex((s) => s.id === slot.id);
    if (featuredIdx !== -1) places.push(`Home 3D #${String(featuredIdx + 1).padStart(2, "0")}`);
    const panelIdx = (DATA.ref2Panels || []).findIndex((p) => p.videoId === slot.id);
    if (panelIdx !== -1) places.push(`Selected Works #0${panelIdx + 1}`);
    const srv = (DATA.services || []).find((s) => s.videoId === slot.id);
    if (srv) places.push(`Service: ${srv.label}`);
    const colIdx = (DATA.collageIds || []).indexOf(slot.id);
    if (colIdx !== -1) places.push(`Collage #0${colIdx + 1}`);
    return places;
  }

  function syncMaps() {
    videoMap = new Map();
    reels.forEach((v) => {
      videoMap.set(v.id, v);
      if (v.slotId) videoMap.set(v.slotId, v);
    });
    const countEl = document.getElementById("hero-reel-count");
    if (countEl) {
      const uploadedCount = reels.filter((v) => Boolean(v.videoUrl)).length;
      countEl.textContent = String(uploadedCount);
    }
  }

  function mergeUploadedReels(uploadedList) {
    const baseIdSet = new Set(baseSlots.map((s) => s.id));
    slotMap = new Map(baseSlots.map((s) => [s.id, { ...s, slotId: s.id, isFilled: false, isPlaceholder: true }]));
    const filledSlotReels = [];
    const nextExtra = [];

    (uploadedList || []).forEach((raw) => {
      const { slotId: parsedSlot, cleanDesc } = parseSlotMeta(raw.desc);
      const targetSlotId = raw.slotId || parsedSlot || (baseIdSet.has(raw.id) ? raw.id : "");
      const cleanItem = {
        ...raw,
        desc: cleanDesc,
        slotId: targetSlotId,
        videoUrl: raw.videoUrl || "",
        thumbUrl: raw.thumbUrl || "",
        isUserAdded: true,
        isFilled: Boolean(raw.videoUrl),
        isPlaceholder: !raw.videoUrl
      };

      if (targetSlotId && slotMap.has(targetSlotId) && !slotMap.get(targetSlotId).isFilled && cleanItem.videoUrl) {
        slotMap.set(targetSlotId, cleanItem);
        filledSlotReels.push(cleanItem);
      } else {
        cleanItem.slotId = "";
        nextExtra.push(cleanItem);
      }
    });

    extraReels = nextExtra;
    const unfilledSlots = Array.from(slotMap.values()).filter((s) => !s.isFilled);
    reels = [...filledSlotReels, ...extraReels, ...unfilledSlots];
    syncMaps();
  }

  function getFeaturedCarouselItems() {
    const featuredBase = baseSlots
      .filter((s) => s.ref1Featured)
      .map((s) => slotMap.get(s.id) || s);
    const featuredExtra = extraReels.filter((r) => r.ref1Featured && r.videoUrl);
    return [...featuredBase, ...featuredExtra];
  }

  async function loadReelsFromDB() {
    try {
      const res = await fetch("/api/reels", { cache: "no-store" });
      if (!res.ok) return;
      const json = await res.json();
      if (Array.isArray(json.reels)) {
        const uploadedOnly = json.reels.filter((r) => Boolean(r.isUserAdded) && Boolean(r.videoUrl));
        mergeUploadedReels(uploadedOnly);
      }
    } catch (_) {}
  }

  document.addEventListener("DOMContentLoaded", async () => {
    initThemeToggle();
    await loadReelsFromDB();
    syncMaps();

    window.PortfolioPlayer.init(reels);

    window.Carousel3D.init(getFeaturedCarouselItems(), (id) => window.PortfolioPlayer.openById(id));

    renderRef2Panels();
    renderServices();
    renderCollage();
    renderAllReelsPopup();
    populateResumeModal();
    initBackgroundMusic();
    initStudioSettings();
    bindNavigationAndForms();

    window.PortfolioAnimations.init();
  });

  function refreshAllReelViews() {
    syncMaps();
    window.PortfolioPlayer.setPlaylist(reels);
    window.Carousel3D.updateItems(getFeaturedCarouselItems());
    renderRef2Panels();
    renderServices();
    renderCollage();
    renderAllReelsPopup(currentFilter);
  }

  /* ------------------------------------------------------------------------
     LIGHT / DARK MODE TOGGLE (Default = Light)
     ------------------------------------------------------------------------ */
  function initThemeToggle() {
    const toggleBtn = document.getElementById("theme-toggle");
    const htmlEl = document.documentElement;
    let saved = "light";
    try {
      const stored = localStorage.getItem(THEME_KEY);
      if (stored === "dark" || stored === "light") saved = stored;
    } catch (_) {}

    function applyTheme(theme) {
      htmlEl.setAttribute("data-theme", theme);
      if (toggleBtn) {
        const isDark = theme === "dark";
        toggleBtn.setAttribute("aria-pressed", isDark ? "true" : "false");
        toggleBtn.setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
        toggleBtn.title = isDark ? "Switch to Light Mode" : "Switch to Dark Mode";
      }
    }

    applyTheme(saved);

    if (toggleBtn) {
      toggleBtn.addEventListener("click", () => {
        const next = htmlEl.getAttribute("data-theme") === "dark" ? "light" : "dark";
        applyTheme(next);
        try {
          localStorage.setItem(THEME_KEY, next);
        } catch (_) {}
      });
    }
  }

  /* ------------------------------------------------------------------------
     2.2 LARGE STACKED STORYTELLING PANELS
     ------------------------------------------------------------------------ */
  function resolveSectionReel(preferredId, category, usedIds) {
    const slotMatch = slotMap.get(preferredId) || videoMap.get(preferredId);
    if (slotMatch && slotMatch.videoUrl) {
      if (usedIds) usedIds.add(slotMatch.id);
      return slotMatch;
    }
    const extraPool = extraReels.filter((v) => v.videoUrl && (!usedIds || !usedIds.has(v.id)));
    if (extraPool.length) {
      const catMatch = category && extraPool.find((v) => v.category === category);
      if (catMatch) {
        if (usedIds) usedIds.add(catMatch.id);
        return catMatch;
      }
    }
    return slotMatch || null;
  }

  function renderRef2Panels() {
    const stack = document.getElementById("ref2-panels-stack");
    if (!stack) return;
    stack.innerHTML = "";
    const usedIds = new Set();

    DATA.ref2Panels.forEach((panel, idx) => {
      const vidObj = resolveSectionReel(panel.videoId, panel.category, usedIds);
      if (!vidObj) return;

      const media = window.PortfolioMedia;
      const hasVideo = Boolean(vidObj.videoUrl);
      const rawThumb = vidObj.thumbUrl || "";
      const thumbSrc = rawThumb
        ? (media ? media.optimizeImageUrl(rawThumb, 960) : rawThumb)
        : (media && hasVideo ? media.deriveVideoPosterUrl(vidObj.videoUrl, 960) : "");
      const hasThumb = Boolean(thumbSrc);

      const article = document.createElement("article");
      article.className = "ref2-panel-card" + (hasVideo ? "" : " is-placeholder");
      article.setAttribute("tabindex", "0");
      article.setAttribute("role", "button");
      article.setAttribute("aria-label", hasVideo ? `Play ${vidObj.title}` : `${panel.eyebrow} — Empty video slot`);
      article.setAttribute("data-cursor", hasVideo ? "PLAY" : "SLOT");

      if (hasThumb) {
        const img = document.createElement("img");
        img.src = thumbSrc;
        img.alt = vidObj.title;
        img.loading = "lazy";
        img.decoding = "async";
        img.addEventListener("error", () => {
          img.hidden = true;
          if (!hasVideo) article.classList.add("is-placeholder");
        });
        article.appendChild(img);
      }

      if (hasVideo) {
        const video = document.createElement("video");
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
        video.preload = "none";
        if (hasThumb) video.poster = thumbSrc;
        article.appendChild(video);
        window.PortfolioPlayer.attachLazyInlineVideo(article, video, vidObj.videoUrl, true, "inline");
      } else {
        const placeholderMark = document.createElement("div");
        placeholderMark.className = "panel-placeholder-mark";
        placeholderMark.setAttribute("aria-hidden", "true");
        placeholderMark.innerHTML = `<span>PROJECT SLOT 0${idx + 1}</span>`;
        article.appendChild(placeholderMark);
      }

      const scrim = document.createElement("div");
      scrim.className = "ref2-panel-scrim";

      const inner = document.createElement("div");
      inner.className = "ref2-panel-inner";
      inner.innerHTML = `
        <div class="ref2-panel-top">
          <span class="ref2-panel-eyebrow">${panel.eyebrow}</span>
          <span class="ref2-panel-date">${hasVideo ? vidObj.dur : panel.dateMeta}</span>
        </div>
        <div class="ref2-panel-bottom">
          <h3 class="ref2-panel-statement">${panel.statement}</h3>
          <div class="ref2-panel-foot">
            <span class="ref2-panel-tag">${panel.tag}</span>
            <span class="ref2-panel-watch">${hasVideo ? `${vidObj.title} &rarr;` : `${vidObj.title} · Ready for video &rarr;`}</span>
          </div>
        </div>
      `;

      article.append(scrim, inner);

      article.addEventListener("click", () => window.PortfolioPlayer.openById(vidObj.id));
      article.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          window.PortfolioPlayer.openById(vidObj.id);
        }
      });

      stack.appendChild(article);
    });
  }

  /* ------------------------------------------------------------------------
     2.3 INTERACTIVE SERVICES + LIVE VIDEO PREVIEW WINDOW
     ------------------------------------------------------------------------ */
  let servicesBound = false;

  function renderServices() {
    const listEl = document.getElementById("services-list");
    const previewFrame = document.getElementById("service-preview-frame");
    const posterEl = document.getElementById("service-preview-poster");
    const videoEl = document.getElementById("service-preview-video");
    const titleEl = document.getElementById("service-preview-title");
    const captionEl = document.getElementById("service-preview-caption");
    if (!listEl || !previewFrame) return;

    let activeServiceIdx = 0;

    function resolveServiceVid(srv) {
      return resolveSectionReel(srv.videoId, srv.category, null);
    }

    function applyServiceMedia(srv, autoPlay) {
      const vidObj = resolveServiceVid(srv);
      if (!vidObj) return;

      const media = window.PortfolioMedia;
      const hasVideo = Boolean(vidObj.videoUrl);
      const rawThumb = vidObj.thumbUrl || "";
      const thumbSrc = rawThumb
        ? (media ? media.optimizeImageUrl(rawThumb, 800) : rawThumb)
        : (media && hasVideo ? media.deriveVideoPosterUrl(vidObj.videoUrl, 800) : "");
      const hasThumb = Boolean(thumbSrc);

      titleEl.textContent = vidObj.title;
      captionEl.textContent = srv.caption;
      previewFrame.setAttribute("data-cursor", hasVideo ? "PLAY" : "SLOT");

      previewFrame.classList.remove("is-playing");
      previewFrame.classList.toggle("is-placeholder", !hasVideo);

      if (hasThumb) {
        posterEl.src = thumbSrc;
        posterEl.alt = vidObj.title;
        posterEl.decoding = "async";
        posterEl.hidden = false;
      } else {
        posterEl.removeAttribute("src");
        posterEl.alt = "";
        posterEl.hidden = true;
      }

      if (hasVideo) {
        videoEl.hidden = false;
        videoEl.preload = "none";
        if (hasThumb) videoEl.poster = thumbSrc;
        if (autoPlay && !document.hidden) {
          if (window.PortfolioPlayer && window.PortfolioPlayer.pauseAllInlineVideos) {
            window.PortfolioPlayer.pauseAllInlineVideos(videoEl);
          }
          const nextSrc = media ? media.optimizeVideoUrl(vidObj.videoUrl, "inline") : vidObj.videoUrl;
          if (videoEl.src !== nextSrc) {
            videoEl.pause();
            videoEl.src = nextSrc;
          }
          previewFrame.classList.add("is-playing");
          videoEl.play().catch(() => {});
        }
      } else {
        videoEl.pause();
        videoEl.removeAttribute("src");
        videoEl.load();
        videoEl.hidden = true;
      }
    }

    function activateService(idx) {
      activeServiceIdx = idx;
      const srv = DATA.services[idx];
      if (!srv) return;

      listEl.querySelectorAll(".service-item-btn").forEach((btn, i) => {
        btn.classList.toggle("is-active", i === idx);
        btn.setAttribute("aria-selected", i === idx ? "true" : "false");
      });

      applyServiceMedia(srv, true);
    }

    listEl.innerHTML = "";
    DATA.services.forEach((srv, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "service-item-btn" + (idx === 0 ? " is-active" : "");
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", idx === 0 ? "true" : "false");
      btn.textContent = srv.label;

      btn.addEventListener("mouseenter", () => activateService(idx));
      btn.addEventListener("click", () => activateService(idx));
      listEl.appendChild(btn);
    });

    previewFrame.dataset.activeServiceIdx = "0";
    if (!servicesBound) {
      previewFrame.addEventListener("click", () => {
        const idx = Number(previewFrame.dataset.activeServiceIdx || 0);
        const srv = DATA.services[idx];
        const vidObj = srv ? resolveServiceVid(srv) : null;
        if (vidObj) window.PortfolioPlayer.openById(vidObj.id);
      });

      previewFrame.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          const idx = Number(previewFrame.dataset.activeServiceIdx || 0);
          const srv = DATA.services[idx];
          const vidObj = srv ? resolveServiceVid(srv) : null;
          if (vidObj) window.PortfolioPlayer.openById(vidObj.id);
        }
      });
      if ("IntersectionObserver" in window && videoEl) {
        const srvIo = new IntersectionObserver(
          (entries) => {
            entries.forEach((entry) => {
              if (!entry.isIntersecting && !videoEl.paused) {
                videoEl.pause();
                previewFrame.classList.remove("is-playing");
              }
            });
          },
          { threshold: 0.05 }
        );
        srvIo.observe(previewFrame);
      }
      servicesBound = true;
    }

    const originalActivate = activateService;
    listEl.querySelectorAll(".service-item-btn").forEach((btn, idx) => {
      btn.onmouseenter = () => {
        previewFrame.dataset.activeServiceIdx = String(idx);
        originalActivate(idx);
      };
      btn.onclick = () => {
        previewFrame.dataset.activeServiceIdx = String(idx);
        originalActivate(idx);
      };
    });

    if (DATA.services[0]) {
      applyServiceMedia(DATA.services[0], false);
    }
  }

  /* ------------------------------------------------------------------------
     2.4 CREATIVE COLLAGE WITH EDITORIAL COVER PAGES & LIVE PLAYBACK
     ------------------------------------------------------------------------ */
  function renderCollage() {
    const grid = document.getElementById("editorial-collage");
    if (!grid) return;
    grid.innerHTML = "";
    const usedIds = new Set();

    DATA.collageIds.forEach((id, idx) => {
      const baseItem = videoMap.get(id);
      const vidObj = resolveSectionReel(id, baseItem && baseItem.category, usedIds);
      if (!vidObj) return;

      const media = window.PortfolioMedia;
      const hasVideo = Boolean(vidObj.videoUrl);
      const rawThumb = vidObj.thumbUrl || "";
      const thumbSrc = rawThumb
        ? (media ? media.optimizeImageUrl(rawThumb, 640) : rawThumb)
        : (media && hasVideo ? media.deriveVideoPosterUrl(vidObj.videoUrl, 640) : "");
      const hasThumb = Boolean(thumbSrc);

      const tile = document.createElement("div");
      tile.className = "collage-tile" + (hasVideo ? "" : " is-placeholder");
      tile.setAttribute("tabindex", "0");
      tile.setAttribute("role", "button");
      tile.setAttribute("aria-label", hasVideo ? `Play ${vidObj.title}` : `${vidObj.title} — Empty reel slot`);
      tile.setAttribute("data-cursor", hasVideo ? "PLAY" : "SLOT");

      if (hasThumb) {
        const img = document.createElement("img");
        img.src = thumbSrc;
        img.alt = vidObj.title;
        img.loading = "lazy";
        img.decoding = "async";
        img.addEventListener("error", () => {
          img.hidden = true;
          if (!hasVideo) tile.classList.add("is-placeholder");
        });
        tile.appendChild(img);
      }

      if (hasVideo) {
        const video = document.createElement("video");
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
        video.preload = "none";
        if (hasThumb) video.poster = thumbSrc;
        tile.appendChild(video);
        window.PortfolioPlayer.attachLazyInlineVideo(tile, video, vidObj.videoUrl, true, "inline");
      }

      const cover = document.createElement("div");
      cover.className = "collage-cover";
      cover.innerHTML = `
        <div class="cover-top">
          <span class="cover-cat">0${idx + 1} &middot; ${vidObj.category}</span>
          <span class="cover-dur">${hasVideo ? vidObj.dur : `SLOT 0${idx + 1}`}</span>
        </div>
        <div class="cover-bottom">
          <strong class="cover-title">${vidObj.title}</strong>
          <span class="cover-sub">${hasVideo ? `${vidObj.series} &middot; ${vidObj.tools}` : `${vidObj.tools} &middot; Ready for video`}</span>
        </div>
      `;

      tile.appendChild(cover);

      tile.addEventListener("click", () => window.PortfolioPlayer.openById(vidObj.id));
      tile.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          window.PortfolioPlayer.openById(vidObj.id);
        }
      });

      grid.appendChild(tile);
    });
  }

  /* ------------------------------------------------------------------------
     PUBLIC READ-ONLY ALL REELS POP-UP MODAL
     ------------------------------------------------------------------------ */
  function renderAllReelsPopup(initialFilter = "ALL") {
    const filtersEl = document.getElementById("vault-filters");
    const gridEl = document.getElementById("vault-grid");
    if (!filtersEl || !gridEl) return;

    const categories = ["ALL", "Promotional Ads", "Reels & Shorts", "Motion Graphics", "Branded Content", "Cinematic Edit"];

    function drawCards(filterCat) {
      currentFilter = filterCat;
      const list = filterCat === "ALL"
        ? reels
        : reels.filter((v) => v.category === filterCat);

      gridEl.innerHTML = "";
      list.forEach((vidObj, idx) => {
        const media = window.PortfolioMedia;
        const hasVideo = Boolean(vidObj.videoUrl);
        const rawThumb = vidObj.thumbUrl || "";
        const thumbSrc = rawThumb
          ? (media ? media.optimizeImageUrl(rawThumb, 480) : rawThumb)
          : (media && hasVideo ? media.deriveVideoPosterUrl(vidObj.videoUrl, 480) : "");
        const hasThumb = Boolean(thumbSrc);

        const card = document.createElement("article");
        card.className = "vault-card" + (hasVideo ? "" : " is-placeholder");
        card.setAttribute("tabindex", "0");
        card.setAttribute("role", "button");
        card.setAttribute("aria-label", hasVideo ? `Play ${vidObj.title}` : `${vidObj.title} — Empty reel slot`);
        card.setAttribute("data-cursor", hasVideo ? "PLAY" : "SLOT");

        const thumbBox = document.createElement("div");
        thumbBox.className = "vault-thumb-box";

        if (hasThumb) {
          const img = document.createElement("img");
          img.src = thumbSrc;
          img.alt = vidObj.title;
          img.loading = "lazy";
          img.decoding = "async";
          img.addEventListener("error", () => {
            img.hidden = true;
            if (!hasVideo) card.classList.add("is-placeholder");
          });
          thumbBox.appendChild(img);
        }

        if (hasVideo) {
          const video = document.createElement("video");
          video.muted = true;
          video.loop = true;
          video.playsInline = true;
          video.preload = "none";
          if (hasThumb) video.poster = thumbSrc;
          thumbBox.appendChild(video);
          window.PortfolioPlayer.attachLazyInlineVideo(card, video, vidObj.videoUrl, false, "vault");
        }

        const coverOverlay = document.createElement("div");
        coverOverlay.className = "vault-cover-overlay";
        coverOverlay.innerHTML = `
          <div class="vault-cover-top">
            <span class="vault-cat-chip">${vidObj.category}</span>
            <span class="vault-dur-badge">${hasVideo ? vidObj.dur : "EMPTY SLOT"}</span>
          </div>
          <div class="vault-cover-play" aria-hidden="true">${hasVideo ? "&#9654;" : "+"}</div>
          <div class="vault-cover-foot">
            <span class="vault-cover-idx">#${String(idx + 1).padStart(2, "0")}</span>
            <span class="vault-cover-res">${vidObj.res.split(" · ")[0]}</span>
          </div>
        `;

        thumbBox.appendChild(coverOverlay);

        const body = document.createElement("div");
        body.className = "vault-card-body";
        body.innerHTML = `
          <span class="vault-card-series">${vidObj.series}</span>
          <h4 class="vault-card-title">${vidObj.title}</h4>
          <span class="vault-card-meta">${hasVideo ? vidObj.tools : `${vidObj.tools} &middot; Upload ready`}</span>
        `;

        card.append(thumbBox, body);

        card.addEventListener("click", () => window.PortfolioPlayer.openById(vidObj.id));
        card.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            window.PortfolioPlayer.openById(vidObj.id);
          }
        });

        gridEl.appendChild(card);
      });
    }

    setVaultFilter = (cat) => {
      const targetCat = categories.includes(cat) ? cat : "ALL";
      filtersEl.querySelectorAll(".vault-filter-btn").forEach((b) => {
        const active = b.dataset.filter === targetCat;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", active ? "true" : "false");
      });
      drawCards(targetCat);
    };

    window.PortfolioPlayer.setAllReelsFilterCallback(setVaultFilter);

    filtersEl.innerHTML = "";
    categories.forEach((cat) => {
      const count = cat === "ALL"
        ? reels.length
        : reels.filter((v) => v.category === cat).length;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "vault-filter-btn" + (cat === initialFilter ? " is-active" : "");
      btn.dataset.filter = cat;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", cat === initialFilter ? "true" : "false");
      btn.textContent = `${cat} (${count})`;
      btn.addEventListener("click", () => setVaultFilter(cat));
      filtersEl.appendChild(btn);
    });

    drawCards(initialFilter);
  }

  /* ------------------------------------------------------------------------
     SECRET STUDIO SETTINGS (Email + PIN Auth -> Upload/Edit/Delete + Inbox + Reset PW)
     ------------------------------------------------------------------------ */
  function extractVideoMetadataAndCover(file) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const vid = document.createElement("video");
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = "auto";
      vid.src = url;

      let settled = false;
      const finish = (meta) => {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(url);
        resolve(meta);
      };

      vid.addEventListener("loadedmetadata", () => {
        const durSec = Number.isFinite(vid.duration) ? vid.duration : 0;
        const m = Math.floor(durSec / 60);
        const s = Math.floor(durSec % 60);
        const durStr = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
        const resStr = vid.videoWidth && vid.videoHeight ? `${vid.videoWidth}×${vid.videoHeight}` : "1080×1920";
        const seekAt = durSec > 1 ? Math.min(durSec * 0.25, 2.0) : 0.1;

        vid.currentTime = seekAt;
        vid.addEventListener("seeked", () => {
          try {
            const canvas = document.createElement("canvas");
            const tw = 720;
            const ratio = vid.videoHeight && vid.videoWidth ? vid.videoHeight / vid.videoWidth : 16 / 9;
            canvas.width = tw;
            canvas.height = Math.round(tw * ratio);
            const ctx = canvas.getContext("2d");
            ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
            canvas.toBlob(
              (blob) => finish({ dur: durStr, res: resStr, coverBlob: blob }),
              "image/jpeg",
              0.88
            );
          } catch (_) {
            finish({ dur: durStr, res: resStr, coverBlob: null });
          }
        }, { once: true });
      });

      vid.addEventListener("error", () => finish({ dur: "00:30", res: "1080×1920", coverBlob: null }));
      setTimeout(() => finish({ dur: "00:30", res: "1080×1920", coverBlob: null }), 5000);
    });
  }

  function initStudioSettings() {
    const openBtn = document.getElementById("open-settings-btn");
    const modal = document.getElementById("settings-modal");
    const backdrop = document.getElementById("settings-backdrop");
    const closeBtn = document.getElementById("settings-close-btn");
    const logoutBtn = document.getElementById("settings-logout-btn");

    const loginForm = document.getElementById("settings-login-form");
    const loginErr = document.getElementById("admin-login-error");
    const consoleView = document.getElementById("settings-console");

    const tabBtns = document.querySelectorAll("[data-settings-tab]");
    const tabPanes = {
      reels: document.getElementById("settings-tab-reels"),
      inbox: document.getElementById("settings-tab-inbox"),
      security: document.getElementById("settings-tab-security")
    };

    const newReelBtn = document.getElementById("admin-new-reel-btn");
    const reelForm = document.getElementById("admin-reel-form");
    const editIdInput = document.getElementById("admin-edit-reel-id");
    const slotIdInput = document.getElementById("admin-slot-id");
    const formHeading = document.getElementById("admin-form-heading");
    const formSub = document.getElementById("admin-form-sub");
    const videoReqHint = document.getElementById("video-req-hint");
    const cancelReelBtn = document.getElementById("cancel-add-reel-btn");
    const retryBtn = document.getElementById("admin-retry-btn");
    const statusEl = document.getElementById("add-reel-status");
    const submitBtn = document.getElementById("submit-add-reel-btn");
    const adminReelsList = document.getElementById("admin-reels-list");
    const adminReelsLabel = document.getElementById("admin-reels-count-label");
    const previewWrap = document.getElementById("admin-video-preview-wrap");
    const previewVideo = document.getElementById("admin-video-preview");
    const previewMeta = document.getElementById("admin-video-preview-meta");
    const progressWrap = document.getElementById("upload-progress-wrap");
    const progressStage = document.getElementById("upload-progress-stage");
    const progressBar = document.getElementById("upload-progress-bar");
    const progressPct = document.getElementById("upload-progress-pct");
    const videoFileInput = document.getElementById("new-reel-video");
    const sortOrderInput = document.getElementById("new-reel-sort-order");

    let isUploading = false;
    let activePreviewBlobUrl = "";

    const CHUNK_BYTES = 20 * 1024 * 1024; // 20 MB chunks for large Cloudinary resumable uploads

    const inboxList = document.getElementById("admin-inbox-list");
    const inboxBadge = document.getElementById("inbox-badge");
    const refreshInboxBtn = document.getElementById("refresh-inbox-btn");

    const resetPwForm = document.getElementById("reset-password-form");
    const secPwStatus = document.getElementById("sec-pw-status");

    if (!modal || !openBtn) return;

    function getToken() {
      try {
        return sessionStorage.getItem(ADMIN_TOKEN_KEY) || "";
      } catch (_) {
        return "";
      }
    }

    function setToken(tok) {
      try {
        if (tok) sessionStorage.setItem(ADMIN_TOKEN_KEY, tok);
        else sessionStorage.removeItem(ADMIN_TOKEN_KEY);
      } catch (_) {}
    }

    const emailInput = document.getElementById("admin-login-email");
    const pinInput = document.getElementById("admin-login-pin");
    const togglePinBtn = document.getElementById("toggle-pin-visibility");

    function setPinVisible(visible) {
      const show = Boolean(visible);
      if (pinInput) pinInput.type = show ? "text" : "password";
      if (togglePinBtn) {
        togglePinBtn.setAttribute("aria-pressed", show ? "true" : "false");
        togglePinBtn.setAttribute("aria-label", show ? "Hide password" : "Show password");
      }
    }

    function clearAuthFields() {
      if (loginForm) loginForm.reset();
      if (emailInput) emailInput.value = "";
      if (pinInput) pinInput.value = "";
      setPinVisible(false);
    }

    if (togglePinBtn && pinInput) {
      togglePinBtn.addEventListener("click", () => {
        setPinVisible(pinInput.type === "password");
        pinInput.focus();
      });
    }

    function showAuthGate() {
      loginForm.hidden = false;
      consoleView.hidden = true;
      logoutBtn.hidden = true;
      loginErr.textContent = "";
      clearAuthFields();
    }

    function showUnlockedConsole() {
      loginForm.hidden = true;
      consoleView.hidden = false;
      logoutBtn.hidden = false;
      renderAdminReelsList();
      loadAdminInbox();
    }

    async function openSettingsModal() {
      clearAuthFields();
      modal.hidden = false;
      window.PortfolioPlayer.updateBodyModalLock();
      const tok = getToken();
      if (tok) {
        try {
          const res = await fetch("/api/admin/verify", {
            headers: { "X-Admin-Token": tok }
          });
          if (res.ok) {
            showUnlockedConsole();
            return;
          }
        } catch (_) {}
      }
      setToken("");
      showAuthGate();
      if (emailInput) emailInput.focus();
    }

    function closeSettingsModal() {
      modal.hidden = true;
      setPinVisible(false);
      window.PortfolioPlayer.updateBodyModalLock();
    }

    openBtn.addEventListener("click", openSettingsModal);
    closeBtn.addEventListener("click", closeSettingsModal);
    backdrop.addEventListener("click", closeSettingsModal);
    document.addEventListener("keydown", (e) => {
      if (!modal.hidden && e.key === "Escape") closeSettingsModal();
    });

    // Tabs switching
    tabBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.settingsTab;
        tabBtns.forEach((b) => {
          const active = b.dataset.settingsTab === key;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-selected", active ? "true" : "false");
        });
        Object.entries(tabPanes).forEach(([k, pane]) => {
          if (pane) pane.hidden = k !== key;
        });
        if (key === "inbox") loadAdminInbox();
      });
    });

    // Login submit
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      loginErr.textContent = "";
      const email = (emailInput ? emailInput.value : "").trim();
      const password = pinInput ? pinInput.value : "";

      try {
        const res = await fetch("/api/admin/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password })
        });
        const data = await res.json();
        if (!res.ok) {
          loginErr.textContent = data.detail || data.error || "Incorrect email or PIN/password.";
          return;
        }
        setToken(data.token);
        clearAuthFields();
        showUnlockedConsole();
      } catch (_) {
        loginErr.textContent = "Server not reachable. Launch portfolio via server.py.";
      }
    });

    // Logout
    logoutBtn.addEventListener("click", async () => {
      const tok = getToken();
      if (tok) {
        await fetch("/api/admin/logout", {
          method: "POST",
          headers: { "X-Admin-Token": tok }
        }).catch(() => {});
      }
      setToken("");
      showAuthGate();
    });

    function setUploadProgress(visible, stageText = "", pct = 0) {
      if (!progressWrap) return;
      progressWrap.hidden = !visible;
      if (!visible) return;
      const clamped = Math.max(0, Math.min(100, Math.round(pct)));
      if (progressStage) progressStage.textContent = stageText;
      if (progressBar) progressBar.style.width = `${clamped}%`;
      if (progressPct) progressPct.textContent = `${clamped}%`;
    }

    function setFormStatus(msg, isError = false) {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.classList.toggle("is-error", Boolean(isError));
    }

    function setVideoPreview(srcOrFile, metaText = "") {
      if (activePreviewBlobUrl) {
        URL.revokeObjectURL(activePreviewBlobUrl);
        activePreviewBlobUrl = "";
      }
      if (!previewWrap || !previewVideo) return;
      if (!srcOrFile) {
        previewVideo.pause();
        previewVideo.removeAttribute("src");
        previewVideo.load();
        previewWrap.hidden = true;
        if (previewMeta) previewMeta.textContent = "";
        return;
      }
      let src = "";
      if (typeof srcOrFile === "string") {
        src = srcOrFile;
      } else {
        activePreviewBlobUrl = URL.createObjectURL(srcOrFile);
        src = activePreviewBlobUrl;
      }
      previewVideo.src = src;
      if (previewMeta) previewMeta.textContent = metaText;
      previewWrap.hidden = false;
    }

    if (videoFileInput) {
      videoFileInput.addEventListener("change", () => {
        const file = videoFileInput.files && videoFileInput.files[0];
        if (retryBtn) retryBtn.hidden = true;
        if (file) {
          const mb = (file.size / (1024 * 1024)).toFixed(2);
          setVideoPreview(file, `${file.name} · ${mb} MB (ready to upload)`);
        } else {
          setVideoPreview(null);
        }
      });
    }

    // New Extra Reel vs Fill Dummy Slot vs Edit Reel Form
    function openCreateExtraReelForm() {
      editIdInput.value = "";
      if (slotIdInput) slotIdInput.value = "";
      reelForm.reset();
      if (sortOrderInput) sortOrderInput.value = "";
      document.getElementById("new-reel-title").placeholder = "e.g. Nike Concept Commercial";
      document.getElementById("new-reel-tools").value = "Premiere Pro · After Effects";
      document.getElementById("new-reel-featured").checked = true;
      formHeading.textContent = "ADD EXTRA REEL";
      if (formSub) formSub.textContent = "Uploads directly to Cloudinary & reflects across All Reels and Home 3D Carousel.";
      videoReqHint.textContent = "*";
      setFormStatus("");
      setUploadProgress(false);
      setVideoPreview(null);
      if (retryBtn) retryBtn.hidden = true;
      reelForm.hidden = false;
      reelForm.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    function openFillSlotForm(slot, slotNum, placements) {
      editIdInput.value = "";
      if (slotIdInput) slotIdInput.value = slot.id;
      reelForm.reset();
      if (sortOrderInput) sortOrderInput.value = "";
      document.getElementById("new-reel-title").placeholder = `e.g. ${slot.title}`;
      document.getElementById("new-reel-series").value = slot.series || "";
      document.getElementById("new-reel-category").value = slot.category || "Reels & Shorts";
      document.getElementById("new-reel-tools").value = slot.tools || "Premiere Pro · After Effects";
      document.getElementById("new-reel-featured").checked = Boolean(slot.ref1Featured);
      formHeading.textContent = `FILL DUMMY SLOT ${String(slotNum).padStart(2, "0")}`;
      if (formSub) {
        formSub.textContent = `Places Cloudinary video directly into: ${placements.join(" · ") || "Portfolio Showcase"}`;
      }
      videoReqHint.textContent = "*";
      setFormStatus("");
      setUploadProgress(false);
      setVideoPreview(null);
      if (retryBtn) retryBtn.hidden = true;
      reelForm.hidden = false;
      reelForm.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    function openEditReelForm(vidObj) {
      editIdInput.value = vidObj.id;
      if (slotIdInput) slotIdInput.value = vidObj.slotId || "";
      reelForm.reset();
      document.getElementById("new-reel-title").value = vidObj.title;
      document.getElementById("new-reel-series").value = vidObj.series;
      document.getElementById("new-reel-category").value = vidObj.category;
      document.getElementById("new-reel-tools").value = vidObj.tools;
      document.getElementById("new-reel-desc").value = vidObj.desc;
      if (sortOrderInput) sortOrderInput.value = Number.isFinite(Number(vidObj.sortOrder)) ? String(vidObj.sortOrder) : "";
      document.getElementById("new-reel-featured").checked = Boolean(vidObj.ref1Featured);
      formHeading.textContent = vidObj.slotId
        ? `EDIT SLOT REEL: ${vidObj.title}`
        : `EDIT EXTRA REEL: ${vidObj.title}`;
      if (formSub) {
        formSub.textContent = vidObj.slotId
          ? "Update title, description, order, or replace video/cover for this slot."
          : "Update metadata, order, or replace video/cover for this extra reel.";
      }
      videoReqHint.textContent = "(OPTIONAL — LEAVE BLANK TO KEEP CURRENT)";
      setFormStatus("");
      setUploadProgress(false);
      if (retryBtn) retryBtn.hidden = true;
      setVideoPreview(vidObj.videoUrl || null, vidObj.videoUrl ? `Current video · ${vidObj.dur} · ${vidObj.res}` : "");
      reelForm.hidden = false;
      reelForm.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    newReelBtn.addEventListener("click", () => {
      if (isUploading) return;
      if (reelForm.hidden || editIdInput.value || (slotIdInput && slotIdInput.value)) {
        openCreateExtraReelForm();
      } else {
        reelForm.hidden = true;
      }
    });

    cancelReelBtn.addEventListener("click", () => {
      if (isUploading) return;
      reelForm.hidden = true;
      editIdInput.value = "";
      if (slotIdInput) slotIdInput.value = "";
      reelForm.reset();
      setFormStatus("");
      setUploadProgress(false);
      setVideoPreview(null);
      if (retryBtn) retryBtn.hidden = true;
    });

    if (retryBtn) {
      retryBtn.addEventListener("click", () => {
        if (!isUploading) {
          reelForm.requestSubmit();
        }
      });
    }

    function makeUploadId() {
      if (window.crypto && typeof window.crypto.randomUUID === "function") {
        return window.crypto.randomUUID();
      }
      return `cldupl-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
    }

    function sendXhrForm(url, formData, headers, onProgress) {
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", url, true);
        Object.entries(headers || {}).forEach(([k, v]) => xhr.setRequestHeader(k, v));

        if (xhr.upload && typeof onProgress === "function") {
          xhr.upload.onprogress = (evt) => {
            if (evt.lengthComputable) onProgress(evt.loaded, evt.total);
          };
        }

        xhr.onload = () => {
          let parsed = {};
          try {
            parsed = JSON.parse(xhr.responseText || "{}");
          } catch (_) {}
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(parsed);
          } else {
            const msg =
              (parsed.error && parsed.error.message) ||
              parsed.detail ||
              parsed.error ||
              `Upload failed (HTTP ${xhr.status})`;
            reject(new Error(msg));
          }
        };
        xhr.onerror = () => reject(new Error("Network error while uploading. Please retry."));
        xhr.onabort = () => reject(new Error("Upload was aborted."));
        xhr.send(formData);
      });
    }

    function sendXhrRaw(url, blob, headers, onProgress) {
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", url, true);
        Object.entries(headers || {}).forEach(([k, v]) => xhr.setRequestHeader(k, v));

        if (xhr.upload && typeof onProgress === "function") {
          xhr.upload.onprogress = (evt) => {
            if (evt.lengthComputable) onProgress(evt.loaded, evt.total);
          };
        }

        xhr.onload = () => {
          let parsed = {};
          try {
            parsed = JSON.parse(xhr.responseText || "{}");
          } catch (_) {}
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(parsed);
          } else {
            reject(new Error(parsed.detail || parsed.error || `Local upload failed (HTTP ${xhr.status})`));
          }
        };
        xhr.onerror = () => reject(new Error("Network error during upload."));
        xhr.send(blob);
      });
    }

    async function uploadChunkWithRetry(url, formData, headers, onProgress, maxRetries = 3) {
      let attempt = 0;
      while (attempt < maxRetries) {
        attempt += 1;
        try {
          return await sendXhrForm(url, formData, headers, onProgress);
        } catch (err) {
          if (attempt >= maxRetries) throw err;
          await new Promise((r) => setTimeout(r, 800 * attempt));
        }
      }
    }

    async function uploadMediaAsset(kind, fileOrBlob, mimeType, fileName, tok, onPctUpdate) {
      setFormStatus(`Requesting secure ${kind} upload signature...`);
      const sigRes = await fetch("/api/cloudinary/signature", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Admin-Token": tok
        },
        body: JSON.stringify({ kind, mimeType, fileName })
      });
      const sigData = await sigRes.json().catch(() => ({}));
      if (!sigRes.ok) {
        throw new Error(sigData.detail || sigData.error || "Could not obtain upload signature.");
      }

      if (sigData.mode === "local_blob") {
        const localRes = await sendXhrRaw(
          `/api/upload-blob?kind=${encodeURIComponent(kind)}`,
          fileOrBlob,
          { "X-Admin-Token": tok, "X-Mime-Type": mimeType },
          (loaded, total) => onPctUpdate && onPctUpdate((loaded / Math.max(1, total)) * 100)
        );
        return { mode: "local_blob", blobId: localRes.blobId, byteSize: localRes.byteSize || fileOrBlob.size || 0 };
      }

      if (sigData.mode !== "cloudinary") {
        throw new Error("Unsupported upload mode returned by server.");
      }

      const totalSize = fileOrBlob.size || 0;
      if (totalSize <= CHUNK_BYTES) {
        const fd = new FormData();
        fd.append("file", fileOrBlob, fileName || (kind === "video" ? "reel.mp4" : "cover.jpg"));
        fd.append("api_key", sigData.apiKey);
        fd.append("timestamp", String(sigData.timestamp));
        fd.append("folder", sigData.folder);
        fd.append("signature", sigData.signature);

        const cldRes = await sendXhrForm(
          sigData.uploadUrl,
          fd,
          {},
          (loaded, total) => onPctUpdate && onPctUpdate((loaded / Math.max(1, total)) * 100)
        );
        if (!cldRes.secure_url || !cldRes.public_id || !cldRes.signature) {
          throw new Error(`Cloudinary did not confirm ${kind} upload.`);
        }
        return { mode: "cloudinary", cld: cldRes };
      }

      // Large files (> 20 MB): Cloudinary chunked resumable upload (no 4 MB Vercel ceiling)
      const uniqueUploadId = makeUploadId();
      const totalChunks = Math.ceil(totalSize / CHUNK_BYTES);
      let finalResponse = null;

      for (let i = 0; i < totalChunks; i++) {
        const start = i * CHUNK_BYTES;
        const end = Math.min(start + CHUNK_BYTES, totalSize);
        const chunkBlob = fileOrBlob.slice(start, end);
        const contentRange = `bytes ${start}-${end - 1}/${totalSize}`;

        const fd = new FormData();
        fd.append("file", chunkBlob, fileName || "reel.mp4");
        fd.append("api_key", sigData.apiKey);
        fd.append("timestamp", String(sigData.timestamp));
        fd.append("folder", sigData.folder);
        fd.append("signature", sigData.signature);

        setFormStatus(`Uploading ${kind} chunk ${i + 1}/${totalChunks}...`);
        const resp = await uploadChunkWithRetry(
          sigData.uploadUrl,
          fd,
          {
            "X-Unique-Upload-Id": uniqueUploadId,
            "Content-Range": contentRange
          },
          (loaded) => {
            if (onPctUpdate) {
              onPctUpdate(((start + loaded) / totalSize) * 100);
            }
          }
        );
        if (resp && resp.secure_url) {
          finalResponse = resp;
        }
      }

      if (!finalResponse || !finalResponse.secure_url || !finalResponse.public_id || !finalResponse.signature) {
        throw new Error(`Chunked ${kind} upload finished without confirmation from Cloudinary.`);
      }
      return { mode: "cloudinary", cld: finalResponse };
    }

    reelForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (isUploading) return;

      const tok = getToken();
      if (!tok) {
        showAuthGate();
        return;
      }

      const editId = editIdInput.value.trim();
      const targetSlotId = slotIdInput ? slotIdInput.value.trim() : "";
      const videoFile = document.getElementById("new-reel-video").files[0];
      const thumbFile = document.getElementById("new-reel-thumb").files[0];
      const title = document.getElementById("new-reel-title").value.trim();
      const series = document.getElementById("new-reel-series").value.trim() || "New Release";
      const category = document.getElementById("new-reel-category").value;
      const tools = document.getElementById("new-reel-tools").value.trim() || "Premiere Pro · After Effects";
      const desc = document.getElementById("new-reel-desc").value.trim();
      const featured = document.getElementById("new-reel-featured").checked;
      const rawOrder = sortOrderInput ? sortOrderInput.value.trim() : "";
      const sortOrderVal = rawOrder !== "" && Number.isFinite(Number(rawOrder)) ? Number(rawOrder) : undefined;

      if (!title) {
        setFormStatus("Please enter a title.", true);
        return;
      }
      if (!editId && !videoFile) {
        setFormStatus("Please select a video file to upload.", true);
        return;
      }
      if (videoFile) {
        const lowerName = (videoFile.name || "").toLowerCase();
        const validMime = ["video/mp4", "video/quicktime", "video/webm"].includes(videoFile.type);
        const validExt = /\.(mp4|mov|webm)$/i.test(lowerName);
        if (!validMime && !validExt) {
          setFormStatus("Unsupported video format. Please upload MP4, MOV, or WebM.", true);
          return;
        }
      }

      isUploading = true;
      submitBtn.disabled = true;
      cancelReelBtn.disabled = true;
      if (retryBtn) retryBtn.hidden = true;

      try {
        let videoUpload = null;
        let thumbUpload = null;
        let dur;
        let resDim;

        if (videoFile) {
          setUploadProgress(true, "Inspecting video...", 2);
          setFormStatus("Inspecting video metadata...");
          const probed = await extractVideoMetadataAndCover(videoFile);
          dur = probed.dur;
          resDim = probed.res;

          videoUpload = await uploadMediaAsset(
            "video",
            videoFile,
            videoFile.type || "video/mp4",
            videoFile.name || "reel.mp4",
            tok,
            (pct) => setUploadProgress(true, `Uploading video directly (${Math.round(pct)}%)`, Math.min(92, pct * 0.92))
          );

          if (thumbFile || (videoUpload.mode === "local_blob" && probed.coverBlob)) {
            const coverToUpload = thumbFile || probed.coverBlob;
            thumbUpload = await uploadMediaAsset(
              "thumbnail",
              coverToUpload,
              (thumbFile && thumbFile.type) || "image/jpeg",
              (thumbFile && thumbFile.name) || "cover.jpg",
              tok,
              (pct) => setUploadProgress(true, "Uploading cover photo...", 92 + pct * 0.05)
            );
          }
        } else if (thumbFile) {
          setUploadProgress(true, "Uploading updated cover...", 10);
          thumbUpload = await uploadMediaAsset(
            "thumbnail",
            thumbFile,
            thumbFile.type || "image/jpeg",
            thumbFile.name || "cover.jpg",
            tok,
            (pct) => setUploadProgress(true, "Uploading cover photo...", 10 + pct * 0.85)
          );
        }

        setUploadProgress(true, "Processing & saving metadata...", 98);
        setFormStatus(editId ? "Saving updates to Neon PostgreSQL..." : "Verifying upload & saving reel...");

        const mediaFields = {};
        if (videoUpload) {
          if (videoUpload.mode === "local_blob") {
            mediaFields.videoBlobId = videoUpload.blobId;
          } else if (videoUpload.cld) {
            const c = videoUpload.cld;
            mediaFields.videoSecureUrl = c.secure_url;
            mediaFields.videoPublicId = c.public_id;
            mediaFields.videoVersion = c.version;
            mediaFields.videoSignature = c.signature;
            mediaFields.videoResourceType = c.resource_type || "video";
            mediaFields.videoFormat = c.format || "mp4";
            mediaFields.videoDuration = c.duration || 0;
            mediaFields.videoWidth = c.width || 0;
            mediaFields.videoHeight = c.height || 0;
            mediaFields.videoBytes = c.bytes || 0;
          }
        }
        if (thumbUpload) {
          if (thumbUpload.mode === "local_blob") {
            mediaFields.thumbBlobId = thumbUpload.blobId;
          } else if (thumbUpload.cld) {
            const ct = thumbUpload.cld;
            mediaFields.thumbSecureUrl = ct.secure_url;
            mediaFields.thumbPublicId = ct.public_id;
            mediaFields.thumbVersion = ct.version;
            mediaFields.thumbSignature = ct.signature;
            mediaFields.thumbResourceType = ct.resource_type || "image";
            mediaFields.thumbBytes = ct.bytes || 0;
          }
        }

        const encodedDesc = encodeSlotMeta(
          desc || `${title} — edited by Priyanshu Nishad.`,
          targetSlotId
        );

        if (editId) {
          const updRes = await fetch(`/api/reels/${encodeURIComponent(editId)}`, {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              "X-Admin-Token": tok
            },
            body: JSON.stringify({
              title,
              series,
              category,
              tools,
              desc: encodedDesc,
              ref1Featured: featured,
              ...(sortOrderVal !== undefined ? { sortOrder: sortOrderVal } : {}),
              ...(dur ? { dur } : {}),
              ...(resDim ? { res: resDim } : {}),
              ...mediaFields
            })
          });
          const updJson = await updRes.json();
          if (!updRes.ok) throw new Error(updJson.detail || updJson.error || "Failed to update reel");
          const { reel } = updJson;
          reel.isUserAdded = true;
          const nextUploaded = reels.filter((r) => Boolean(r.isUserAdded) && Boolean(r.videoUrl)).map((r) => (r.id === editId ? reel : r));
          mergeUploadedReels(nextUploaded);
        } else {
          const createRes = await fetch("/api/reels", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Admin-Token": tok
            },
            body: JSON.stringify({
              title,
              series,
              category,
              ...(dur ? { dur } : {}),
              ...(resDim ? { res: resDim } : {}),
              ...(sortOrderVal !== undefined ? { sortOrder: sortOrderVal } : {}),
              tools,
              desc: encodedDesc,
              ref1Featured: featured,
              ...mediaFields
            })
          });
          const createJson = await createRes.json();
          if (!createRes.ok) throw new Error(createJson.detail || createJson.error || "Failed to save reel metadata");
          const { reel } = createJson;
          reel.isUserAdded = true;
          const nextUploaded = [reel, ...reels.filter((r) => Boolean(r.isUserAdded) && Boolean(r.videoUrl))];
          mergeUploadedReels(nextUploaded);
        }

        setUploadProgress(true, "Saved cleanly!", 100);
        setFormStatus("Upload & save completed!");
        refreshAllReelViews();
        renderAdminReelsList();
        reelForm.hidden = true;
        editIdInput.value = "";
        if (slotIdInput) slotIdInput.value = "";
        reelForm.reset();
        setVideoPreview(null);
        setUploadProgress(false);
        setFormStatus("");
      } catch (err) {
        setUploadProgress(false);
        setFormStatus(err.message || "Upload failed. Check connection and click RETRY UPLOAD.", true);
        if (retryBtn) retryBtn.hidden = false;
      } finally {
        isUploading = false;
        submitBtn.disabled = false;
        cancelReelBtn.disabled = false;
      }
    });

    async function reorderExtraReel(idxA, idxB) {
      const tok = getToken();
      if (!tok) return;
      const itemA = extraReels[idxA];
      const itemB = extraReels[idxB];
      if (!itemA || !itemB) return;

      const orderA = Number(itemA.sortOrder ?? idxA);
      const orderB = Number(itemB.sortOrder ?? idxB);
      const nextOrderA = orderB === orderA ? (idxB > idxA ? orderA + 1 : orderA - 1) : orderB;
      const nextOrderB = orderA;

      await Promise.all([
        fetch(`/api/reels/${encodeURIComponent(itemA.id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", "X-Admin-Token": tok },
          body: JSON.stringify({ sortOrder: nextOrderA })
        }),
        fetch(`/api/reels/${encodeURIComponent(itemB.id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", "X-Admin-Token": tok },
          body: JSON.stringify({ sortOrder: nextOrderB })
        })
      ]);

      await loadReelsFromDB();
      refreshAllReelViews();
      renderAdminReelsList();
    }

    async function deleteAdminReelById(reelId) {
      const tok = getToken();
      if (!tok) return;
      const res = await fetch(`/api/reels/${encodeURIComponent(reelId)}`, {
        method: "DELETE",
        headers: { "X-Admin-Token": tok }
      });
      if (!res.ok) return;
      const remainingUploaded = reels.filter((item) => Boolean(item.isUserAdded) && Boolean(item.videoUrl) && item.id !== reelId);
      mergeUploadedReels(remainingUploaded);
      refreshAllReelViews();
      renderAdminReelsList();
    }

    function renderAdminReelsList() {
      if (!adminReelsList) return;
      const filledCount = baseSlots.filter((s) => Boolean(slotMap.get(s.id) && slotMap.get(s.id).isFilled)).length;
      if (adminReelsLabel) {
        adminReelsLabel.textContent = `${filledCount} / ${baseSlots.length} dummy slots filled · ${extraReels.length} extra reel${extraReels.length === 1 ? "" : "s"}`;
      }
      adminReelsList.innerHTML = "";

      // Filter toolbar for dummy slots
      const filterBar = document.createElement("div");
      filterBar.className = "admin-slot-filters";
      [
        { key: "ALL", label: `ALL DUMMY SLOTS (${baseSlots.length})` },
        { key: "EMPTY", label: `EMPTY (${baseSlots.length - filledCount})` },
        { key: "FILLED", label: `FILLED (${filledCount})` }
      ].forEach((tab) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "vault-filter-btn" + (currentAdminSlotFilter === tab.key ? " is-active" : "");
        btn.textContent = tab.label;
        btn.addEventListener("click", () => {
          currentAdminSlotFilter = tab.key;
          renderAdminReelsList();
        });
        filterBar.appendChild(btn);
      });
      adminReelsList.appendChild(filterBar);

      // Section 1: Dummy Website Slots (fill empty places)
      const slotsHead = document.createElement("div");
      slotsHead.className = "admin-section-head";
      slotsHead.innerHTML = `<strong>WEBSITE DUMMY PLACEHOLDER SLOTS</strong><span>Upload into any empty slot below — it updates that spot on the site immediately</span>`;
      adminReelsList.appendChild(slotsHead);

      const visibleSlots = baseSlots
        .map((baseSlot, idx) => ({ baseSlot, idx, current: slotMap.get(baseSlot.id) || baseSlot }))
        .filter(({ current }) => {
          if (currentAdminSlotFilter === "EMPTY") return !current.isFilled;
          if (currentAdminSlotFilter === "FILLED") return Boolean(current.isFilled);
          return true;
        });

      if (!visibleSlots.length) {
        const emptyMsg = document.createElement("p");
        emptyMsg.className = "settings-auth-hint";
        emptyMsg.textContent = currentAdminSlotFilter === "FILLED"
          ? "No dummy slots filled yet. Switch to EMPTY or ALL DUMMY SLOTS to upload into any spot."
          : "All dummy website slots are currently filled!";
        adminReelsList.appendChild(emptyMsg);
      }

      visibleSlots.forEach(({ baseSlot, idx, current }) => {
        const slotNum = idx + 1;
        const placements = getSlotPlacements(baseSlot);
        const isFilled = Boolean(current.isFilled);

        const row = document.createElement("div");
        row.className = "admin-reel-row" + (isFilled ? " is-filled-slot" : " is-empty-slot");
        const thumbMarkup = isFilled && current.thumbUrl
          ? `<img src="${current.thumbUrl}" alt="${current.title}" class="admin-reel-thumb" loading="lazy" />`
          : `<div class="admin-reel-thumb is-placeholder" aria-hidden="true"><span class="admin-slot-num">${String(slotNum).padStart(2, "0")}</span></div>`;

        row.innerHTML = `
          ${thumbMarkup}
          <div class="admin-reel-info">
            <div class="admin-slot-meta-row">
              <span class="admin-slot-badge ${isFilled ? "is-filled" : "is-empty"}">${isFilled ? "FILLED" : "EMPTY SLOT"}</span>
              <span class="admin-slot-places">${placements.join(" · ") || "All Reels"}</span>
            </div>
            <strong>${isFilled ? current.title : baseSlot.title}</strong>
            <span>${isFilled ? `${current.series} · ${current.category} · ${current.dur}` : `Default: ${baseSlot.category} · ${baseSlot.tools}`}</span>
          </div>
          <div class="admin-reel-actions">
            ${isFilled
              ? `<button type="button" class="admin-edit-btn">EDIT / REPLACE</button><button type="button" class="vault-delete-btn">CLEAR SLOT</button>`
              : `<button type="button" class="add-reel-trigger-btn admin-fill-btn">+ UPLOAD TO SLOT</button>`
            }
          </div>
        `;

        if (isFilled) {
          row.querySelector(".admin-edit-btn").addEventListener("click", () => openEditReelForm(current));
          row.querySelector(".vault-delete-btn").addEventListener("click", () => deleteAdminReelById(current.id));
        } else {
          row.querySelector(".admin-fill-btn").addEventListener("click", () => openFillSlotForm(baseSlot, slotNum, placements));
        }

        adminReelsList.appendChild(row);
      });

      // Section 2: Extra Reels (beyond dummy slots)
      const extraHead = document.createElement("div");
      extraHead.className = "admin-section-head";
      extraHead.innerHTML = `<strong>EXTRA REELS (${extraReels.length})</strong><span>Additional reels added beyond the dummy slots — reflected in All Reels &amp; Home 3D</span>`;
      adminReelsList.appendChild(extraHead);

      if (!extraReels.length) {
        const extraHint = document.createElement("p");
        extraHint.className = "settings-auth-hint";
        extraHint.textContent = "No extra reels uploaded yet. Use + ADD EXTRA REEL above to add more videos anytime.";
        adminReelsList.appendChild(extraHint);
        return;
      }

      extraReels.forEach((r, idx) => {
        const row = document.createElement("div");
        row.className = "admin-reel-row is-filled-slot";
        const thumbMarkup = r.thumbUrl
          ? `<img src="${r.thumbUrl}" alt="${r.title}" class="admin-reel-thumb" loading="lazy" />`
          : `<div class="admin-reel-thumb is-placeholder" aria-hidden="true"></div>`;
        row.innerHTML = `
          ${thumbMarkup}
          <div class="admin-reel-info">
            <div class="admin-slot-meta-row">
              <span class="admin-slot-badge is-extra">EXTRA REEL</span>
              <span class="admin-slot-places">${r.ref1Featured ? "Home 3D + All Reels" : "All Reels"} &middot; Order #${r.sortOrder ?? idx}</span>
            </div>
            <strong>${r.title}</strong>
            <span>${r.series} &middot; ${r.category} &middot; ${r.dur}</span>
          </div>
          <div class="admin-reel-actions">
            <button type="button" class="admin-edit-btn admin-order-btn admin-up-btn" title="Move up" ${idx === 0 ? "disabled" : ""}>&#8593;</button>
            <button type="button" class="admin-edit-btn admin-order-btn admin-down-btn" title="Move down" ${idx === extraReels.length - 1 ? "disabled" : ""}>&#8595;</button>
            <button type="button" class="admin-edit-btn">EDIT</button>
            <button type="button" class="vault-delete-btn">DELETE</button>
          </div>
        `;

        row.querySelector(".admin-up-btn").addEventListener("click", () => reorderExtraReel(idx, idx - 1));
        row.querySelector(".admin-down-btn").addEventListener("click", () => reorderExtraReel(idx, idx + 1));
        row.querySelector(".admin-edit-btn:not(.admin-order-btn)").addEventListener("click", () => openEditReelForm(r));
        row.querySelector(".vault-delete-btn").addEventListener("click", () => deleteAdminReelById(r.id));
        adminReelsList.appendChild(row);
      });
    }

    async function loadAdminInbox() {
      const tok = getToken();
      if (!tok || !inboxList) return;
      try {
        const res = await fetch("/api/admin/messages", {
          headers: { "X-Admin-Token": tok },
          cache: "no-store"
        });
        if (!res.ok) return;
        const { messages } = await res.json();
        if (inboxBadge) inboxBadge.textContent = messages.length ? `(${messages.length})` : "";
        inboxList.innerHTML = "";
        if (!messages.length) {
          inboxList.innerHTML = `<p class="settings-auth-hint">No inquiries received yet.</p>`;
          return;
        }
        messages.forEach((m) => {
          const card = document.createElement("div");
          card.className = "admin-inbox-card";
          const dateLabel = m.createdAt ? new Date(m.createdAt).toLocaleString() : "";
          card.innerHTML = `
            <div class="admin-inbox-top">
              <strong>${m.email}</strong>
              <span>${dateLabel}</span>
            </div>
            <p class="admin-inbox-msg"></p>
            <div class="admin-reel-actions">
              <a href="mailto:${encodeURIComponent(m.email)}" class="admin-edit-btn">REPLY VIA EMAIL</a>
              <button type="button" class="vault-delete-btn">DELETE</button>
            </div>
          `;
          card.querySelector(".admin-inbox-msg").textContent = m.message;
          card.querySelector(".vault-delete-btn").addEventListener("click", async () => {
            const delRes = await fetch(`/api/admin/messages/${m.id}`, {
              method: "DELETE",
              headers: { "X-Admin-Token": tok }
            });
            if (delRes.ok) loadAdminInbox();
          });
          inboxList.appendChild(card);
        });
      } catch (_) {}
    }

    if (refreshInboxBtn) {
      refreshInboxBtn.addEventListener("click", loadAdminInbox);
    }

    // Change / Reset Password
    if (resetPwForm) {
      resetPwForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        secPwStatus.textContent = "";
        const tok = getToken();
        if (!tok) {
          showAuthGate();
          return;
        }
        const currentPassword = document.getElementById("sec-current-pw").value;
        const newPassword = document.getElementById("sec-new-pw").value;
        const confirmPw = document.getElementById("sec-confirm-pw").value;
        if (newPassword !== confirmPw) {
          secPwStatus.textContent = "New password and confirmation do not match.";
          return;
        }
        if (newPassword.length < 4) {
          secPwStatus.textContent = "Minimum 4 characters required.";
          return;
        }
        try {
          const res = await fetch("/api/admin/change-password", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Admin-Token": tok
            },
            body: JSON.stringify({ currentPassword, newPassword })
          });
          const data = await res.json();
          if (!res.ok) {
            secPwStatus.textContent = data.detail || data.error || "Could not update password.";
            return;
          }
          resetPwForm.reset();
          secPwStatus.textContent = "PIN / Password updated successfully!";
        } catch (_) {
          secPwStatus.textContent = "Server error updating password.";
        }
      });
    }
  }

  /* ------------------------------------------------------------------------
     BACKGROUND MUSIC WIDGET (Muted initially, low 18% volume, continuous loop)
     ------------------------------------------------------------------------ */
  function initBackgroundMusic() {
    const audio = document.getElementById("bg-music-audio");
    const toggle = document.getElementById("bg-music-toggle");
    if (!audio || !toggle) return;

    const BG_VOLUME = 0.18;
    audio.volume = BG_VOLUME;
    audio.loop = true;
    audio.muted = true;

    let userEnabled = false;

    function syncUI(isPlaying) {
      toggle.classList.toggle("is-playing", isPlaying);
      toggle.setAttribute("aria-pressed", isPlaying ? "true" : "false");
      toggle.title = isPlaying ? "Background music (Playing)" : "Background music (Muted)";
    }

    toggle.addEventListener("click", () => {
      userEnabled = !userEnabled;
      if (userEnabled) {
        audio.muted = false;
        audio.volume = BG_VOLUME;
        audio.play().then(() => {
          syncUI(true);
        }).catch(() => {
          userEnabled = false;
          syncUI(false);
        });
      } else {
        audio.pause();
        audio.muted = true;
        syncUI(false);
      }
    });

    window.PortfolioPlayer.setMusicDuckHook((shouldDuck) => {
      if (!userEnabled) return;
      if (shouldDuck) {
        audio.pause();
      } else {
        audio.muted = false;
        audio.volume = BG_VOLUME;
        audio.play().catch(() => {});
      }
    });
  }

  /* ------------------------------------------------------------------------
     RESUME MODAL HYDRATION
     ------------------------------------------------------------------------ */
  function populateResumeModal() {
    const p = DATA.profile;
    const sum = document.getElementById("res-summary");
    const skills = document.getElementById("res-skills");
    const deg = document.getElementById("res-edu-degree");
    const school = document.getElementById("res-edu-school");
    const interests = document.getElementById("res-interests");

    if (sum) sum.textContent = p.summary;
    if (skills) skills.innerHTML = p.skills.map((s) => `<li>${s}</li>`).join("");
    if (deg) deg.textContent = p.education.degree;
    if (school) school.textContent = `${p.education.college} · ${p.education.years}`;
    if (interests) interests.innerHTML = p.interests.map((i) => `<li>${i}</li>`).join("");
  }

  /* ------------------------------------------------------------------------
     NAVIGATION, MOBILE DRAWER, ALL REELS TRIGGERS & WORKING CONTACT FORM
     ------------------------------------------------------------------------ */
  function bindNavigationAndForms() {
    const mobileBtn = document.getElementById("mobile-menu-btn");
    const mobileDrawer = document.getElementById("mobile-drawer");

    function closeMobileDrawer() {
      if (!mobileDrawer || !mobileBtn) return;
      mobileDrawer.hidden = true;
      mobileBtn.classList.remove("is-open");
      mobileBtn.setAttribute("aria-expanded", "false");
    }

    if (mobileBtn && mobileDrawer) {
      mobileBtn.addEventListener("click", () => {
        const nextOpen = mobileDrawer.hidden;
        mobileDrawer.hidden = !nextOpen;
        mobileBtn.classList.toggle("is-open", nextOpen);
        mobileBtn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
      });
    }

    document.querySelectorAll("[data-scroll-to]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.preventDefault();
        closeMobileDrawer();
        const dest = el.getAttribute("data-scroll-to");
        window.PortfolioAnimations.scrollToTarget(dest);
      });
    });

    [
      "nav-all-reels-btn",
      "hero-open-all-reels",
      "collage-open-all-reels",
      "mobile-all-reels-btn"
    ].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) {
        btn.addEventListener("click", () => {
          closeMobileDrawer();
          window.PortfolioPlayer.openAllReels("ALL");
        });
      }
    });

    document.querySelectorAll("[data-filter-popup]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const filter = btn.getAttribute("data-filter-popup") || "ALL";
        window.PortfolioPlayer.openAllReels(filter);
      });
    });

    ["open-resume-btn", "footer-open-resume", "mobile-resume-btn"].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) {
        btn.addEventListener("click", () => {
          closeMobileDrawer();
          window.PortfolioPlayer.openResume();
        });
      }
    });

    const copyBtn = document.getElementById("copy-email-btn");
    if (copyBtn) {
      copyBtn.addEventListener("click", () => {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(DATA.profile.email).then(() => {
            copyBtn.textContent = "COPIED";
            setTimeout(() => {
              copyBtn.textContent = "COPY";
            }, 1800);
          }).catch(() => {});
        }
      });
    }

    // Contact Me -> saves straight to SQLite contact_messages via POST /api/contact
    const form = document.getElementById("contact-form");
    const feedback = document.getElementById("contact-feedback");
    const submitContactBtn = document.getElementById("contact-submit-btn");
    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const email = document.getElementById("contact-email").value.trim();
        const message = document.getElementById("contact-message").value.trim();
        if (!email || !message) {
          feedback.textContent = "Please enter both your email address and a brief message.";
          return;
        }

        if (submitContactBtn) submitContactBtn.disabled = true;
        feedback.textContent = "Sending message...";
        try {
          const res = await fetch("/api/contact", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, message })
          });
          const data = await res.json();
          if (!res.ok) {
            feedback.textContent = data.detail || data.error || "Please check your email and message.";
            return;
          }
          feedback.innerHTML = `Message sent and saved for Priyanshu! Need urgent reply? Call <a href="tel:+919113846754">${DATA.profile.phone}</a>.`;
          form.reset();
        } catch (_) {
          const subject = encodeURIComponent(`Video Editing Inquiry from ${email}`);
          const body = encodeURIComponent(`From: ${email}\n\n${message}`);
          feedback.innerHTML = `Saved locally failed — <a href="mailto:${DATA.profile.email}?subject=${subject}&body=${body}">click here to send via your email app</a>.`;
        } finally {
          if (submitContactBtn) submitContactBtn.disabled = false;
        }
      });
    }
  }
})();
